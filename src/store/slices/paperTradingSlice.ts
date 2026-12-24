import {
  createInitialRiskManagerState,
  evaluateAtmPositionUpdate,
  evaluateRiskManager,
  getUtcTradingDayKey,
  type RiskManagerState,
} from '../../utils/smartDomAtm';
import { getMarketSessionStatus } from '../../utils/marketHours';
import {
  findBestTickerSnapshot,
  isCandleMatchingChart,
  resolveActiveInstrument,
} from '../../utils/live-price';
import {
  getPaperAccountCurrency,
  getPaperAccountDefaultBalance,
  normalizePaperAccountId,
  type PaperAccountId,
} from '../../services/trading/DualPaperAccounts';
import {
  getBrokerSpecification,
  convertAmountToAccountCurrency,
  calculateOrderFees,
} from '../../services/trading/ExchangeSpecEngine';
import {
  evaluateOptionWithDecay,
  evaluateAnchoredOptionPrice,
  isIndianOptionSymbol,
  isIndianOptionUnderlying,
  isOptionSymbolLike,
  isSameOptionExpiryWindow,
  normalizeOptionUnderlyingKey,
  normalizeSignedOptionTheta,
  parseOptionContract,
  parseOptionExpiryTimestampMs,
} from '../../services/trading/OptionPricingEngine';
import type {
  LiveOrderRecord,
  OptionContractQuote,
  OptionPositionMeta,
  PaperAccount,
  PaperOrder,
  PaperOrderActionResult,
  PaperOrderSide,
  PaperPosition,
  PaperTradeRecord,
} from '../../types/market';
import type { AppState, StoreSet } from '../types';
import {
  tryWriteLocalStorageJson,
  capPaperOrders,
  capPaperTradeHistory,
  DEFAULT_PAPER_ACCOUNT,
  DEFAULT_NSE_PAPER_ACCOUNT,
  resolveDesktopPaperAccountId,
  persistPaperTrading,
} from '../storageHelpers';
import {
  smartDomAtmRuntimeMap,
  appendAutoLoggedJournalEntries,
  hasPaperEvaluationTargetsForTick,
  resolveOptionQuoteSnapshot,
  resolveUnderlyingSpotFromSnapshots,
  resolveOptionUnderlyingInstrument,
  doesPaperItemMatchTickTarget,
  computePositionPnLMetrics,
  resolveEffectivePaperSpec,
  sumPositionsUnrealizedInAccountCurrency,
  buildCalibratedOptionDetails,
  evaluateOptionSlTpTrigger,
} from '../tradingHelpers';

export type PaperTradingSlice = Pick<
  AppState,
  | 'dismissPaperOrderNotice'
  | 'applyV2PaperOrder'
  | 'applyV2PaperPosition'
  | 'placePaperOrder'
  | 'closePaperPosition'
  | 'cancelPaperOrder'
  | 'updatePaperOrderPrice'
  | 'updatePaperOrderSlTp'
  | 'updatePaperPositionSlTp'
  | 'switchPaperAccount'
  | 'resetPaperAccount'
  | 'setPaperAccountBalance'
  | 'evaluatePaperOrdersAndPositions'
  | 'syncPaperOptionsFromChain'
  | 'toggleVisualOrder'
  | 'setDraftVisualOrder'
>;

export const createPaperTradingSlice = (set: StoreSet): PaperTradingSlice => ({
  dismissPaperOrderNotice: () => set({ paperOrderNotice: null }),

  applyV2PaperOrder: (order) =>
    set((prev) => {
      const idx = prev.paperOrders.findIndex((o) => o.id === order.id);
      const nextOrders =
        idx >= 0
          ? prev.paperOrders.map((o, i) => (i === idx ? order : o))
          : [order, ...prev.paperOrders];
      persistPaperTrading(
        prev.paperAccount,
        prev.paperPositions,
        nextOrders,
        prev.paperTradeHistory,
        prev.activePaperAccountId,
        prev.paperAccountsById,
      );
      return { paperOrders: nextOrders };
    }),
  applyV2PaperPosition: (position) =>
    set((prev) => {
      const idx = prev.paperPositions.findIndex((p) => p.id === position.id);
      const nextPositions =
        idx >= 0
          ? prev.paperPositions.map((p, i) => (i === idx ? position : p))
          : [position, ...prev.paperPositions];
      persistPaperTrading(
        prev.paperAccount,
        nextPositions,
        prev.paperOrders,
        prev.paperTradeHistory,
        prev.activePaperAccountId,
        prev.paperAccountsById,
      );
      return { paperPositions: nextPositions };
    }),

  placePaperOrder: (order) => {
    let outcome: PaperOrderActionResult = { ok: true };
    set((prev) => {
      if (typeof order.qty !== 'number' || !Number.isFinite(order.qty) || order.qty <= 0) {
        outcome = { ok: false, reason: 'Order quantity must be a positive finite number.' };
        return {};
      }
      if (
        order.price !== undefined &&
        order.price !== null &&
        (typeof order.price !== 'number' || !Number.isFinite(order.price) || order.price <= 0)
      ) {
        outcome = { ok: false, reason: 'Order price must be a positive finite number.' };
        return {};
      }
      if (
        order.stopPrice !== undefined &&
        order.stopPrice !== null &&
        (typeof order.stopPrice !== 'number' || !Number.isFinite(order.stopPrice) || order.stopPrice <= 0)
      ) {
        outcome = { ok: false, reason: 'Stop trigger price must be a positive finite number.' };
        return {};
      }

      let resolvedOptionDetails = order.optionDetails;
      const targetSymHint = order.symbol || prev.selectedSymbol;
      const targetIdHint = order.instrumentId || prev.selectedInstrumentId;
      if (!resolvedOptionDetails && isOptionSymbolLike(targetSymHint, targetIdHint)) {
        const parsedOpt = parseOptionContract(targetSymHint || targetIdHint);
        const rawChartLtp = prev.isReplayActive
          ? prev.candles[prev.candles.length - 1]?.close
          : (prev.tickerSnapshots[targetIdHint]?.lastPrice ??
            prev.tickerSnapshots[targetSymHint]?.lastPrice ??
            prev.candles[prev.candles.length - 1]?.close);
        const autoSpot = prev.isReplayActive
          ? undefined
          : resolveUnderlyingSpotFromSnapshots(
              prev.tickerSnapshots,
              prev.instruments,
              targetIdHint,
              parsedOpt.underlyingLookupSymbol || parsedOpt.underlying,
              {
                strike: parsedOpt.strike,
                optionType: parsedOpt.optionType,
                expiryMs: parsedOpt.expiryMs,
                underlyingSymbol: parsedOpt.underlying,
                contractSymbol: targetSymHint,
              },
            );
        resolvedOptionDetails = {
          strike: parsedOpt.strike,
          optionType: parsedOpt.optionType,
          expiryMs: parsedOpt.expiryMs,
          iv: isIndianOptionSymbol(targetSymHint, targetIdHint) ? 15 : 50,
          underlyingSymbol: parsedOpt.underlying,
          contractSymbol: targetSymHint.replace(/^(?:FYERS:OPTIONS:|OPTION:|NSE:|BSE:)/i, ''),
          entrySpotPrice: autoSpot && autoSpot > 0 ? autoSpot : undefined,
          lastExchangeQuote: rawChartLtp && rawChartLtp > 0 ? rawChartLtp : undefined,
          lastExchangeQuoteAtMs:
            rawChartLtp && rawChartLtp > 0
              ? (prev.isReplayActive ? (prev.candles[prev.candles.length - 1]?.openTimeMs ?? Date.now()) : Date.now())
              : undefined,
          lastExchangeSpot: autoSpot && autoSpot > 0 ? autoSpot : undefined,
        };
      }

      const underlyingInst = resolveOptionUnderlyingInstrument(
        prev.instruments,
        prev.selectedInstrumentId,
        prev.selectedSymbol,
        resolvedOptionDetails,
        order.symbol,
      );
      const fallbackIndianInstId =
        resolvedOptionDetails && isIndianOptionUnderlying(resolvedOptionDetails.underlyingSymbol || order.symbol)
          ? `FYERS:INDEX:${normalizeOptionUnderlyingKey(resolvedOptionDetails.underlyingSymbol) === 'NIFTY' ? 'NIFTY50' : normalizeOptionUnderlyingKey(resolvedOptionDetails.underlyingSymbol)}`
          : '';
      const instrumentId =
        order.instrumentId ||
        (resolvedOptionDetails
          ? underlyingInst?.id || fallbackIndianInstId || prev.selectedInstrumentId || prev.selectedSymbol
          : prev.selectedInstrumentId || prev.selectedSymbol);
      const symbol =
        order.symbol ||
        (resolvedOptionDetails
          ? `${normalizeOptionUnderlyingKey(resolvedOptionDetails.underlyingSymbol || prev.selectedSymbol) || prev.selectedSymbol} ${resolvedOptionDetails.strike} ${resolvedOptionDetails.optionType === 'CALL' ? 'CE' : 'PE'}`
          : prev.selectedSymbol);
      const inst =
        resolveActiveInstrument(prev.instruments, instrumentId, symbol, prev.selectedExchange) ??
        prev.instruments.find((i) => i.id === instrumentId || i.symbol === symbol) ??
        prev.instruments.find((i) => i.id === prev.selectedInstrumentId || i.symbol === prev.selectedSymbol) ??
        underlyingInst;
      const specInstrumentHint = resolvedOptionDetails
        ? {
            ...(inst || {}),
            productType: 'OPTIONS' as const,
            dataProvider:
              order.exchange === 'INDIAN_MARKET'
                ? (inst?.dataProvider || 'FYERS')
                : (order.exchange || inst?.dataProvider),
          }
        : inst;
      const specSymbolHint = resolvedOptionDetails
        ? (order.instrumentId || resolvedOptionDetails.contractSymbol || symbol || prev.selectedInstrumentId)
        : symbol;
      const { spec: effectiveSpec, multiplier } = resolveEffectivePaperSpec({
        instrument: specInstrumentHint,
        symbol: specSymbolHint,
        multiplierOverride: order.multiplier,
        exchangeHint: order.exchange,
        brokerProfile: resolvedOptionDetails ? 'AUTO' : prev.paperBrokerProfile,
        isOption: Boolean(resolvedOptionDetails),
      });
      const spec = effectiveSpec;
      const histLastCandle = prev.candles.length > 0 ? prev.candles[prev.candles.length - 1] : null;
      const matchingLiveCandle =
        !prev.isReplayActive &&
        isCandleMatchingChart(prev.latestLiveCandle, instrumentId, symbol, inst?.id)
          ? prev.latestLiveCandle
          : null;
      const lastCandle =
        matchingLiveCandle && (!histLastCandle || matchingLiveCandle.openTimeMs >= histLastCandle.openTimeMs)
          ? matchingLiveCandle
          : histLastCandle;
      const nonOptionCandleClose =
        lastCandle && !isOptionSymbolLike(prev.selectedSymbol, prev.selectedInstrumentId)
          ? lastCandle.close
          : undefined;
      // Strict Replay isolation: never read live tickerSnapshots when Bar Replay is active
      const snap = prev.isReplayActive
        ? undefined
        : !isOptionSymbolLike(instrumentId)
          ? findBestTickerSnapshot(prev.tickerSnapshots, instrumentId, symbol, inst?.id)
          : !isOptionSymbolLike(prev.selectedInstrumentId)
            ? findBestTickerSnapshot(
                prev.tickerSnapshots,
                prev.selectedInstrumentId,
                prev.selectedSymbol,
                inst?.id,
              )
            : undefined;
      const resolvedSpot = prev.isReplayActive
        ? nonOptionCandleClose
        : (resolveUnderlyingSpotFromSnapshots(
            prev.tickerSnapshots,
            prev.instruments,
            instrumentId,
            symbol,
            resolvedOptionDetails,
          ) ??
          snap?.lastPrice ??
          nonOptionCandleClose);
      const underlyingSpot = resolvedSpot ?? (typeof order.price === 'number' && order.price > 0 ? order.price : 0);
      const explicitNow =
        typeof order.nowMs === 'number' && Number.isFinite(order.nowMs) && order.nowMs > 0
          ? order.nowMs
          : null;
      const now = explicitNow ?? (prev.isReplayActive && lastCandle ? lastCandle.openTimeMs : Date.now());
      const sessionInst =
        prev.instruments.find((i) => i.id === instrumentId || i.symbol === symbol) ??
        underlyingInst ??
        null;
      const sessionStatus = getMarketSessionStatus({
        symbol,
        instrumentId,
        provider: sessionInst?.dataProvider || order.exchange || effectiveSpec.exchangeType,
        exchange: order.exchange ?? effectiveSpec.exchangeType,
        assetCategory: sessionInst?.assetCategory,
        nowMs: now,
      });
      const isSessionOpen = prev.isReplayActive || sessionStatus.isOpen;

      if (!isSessionOpen && order.type === 'MARKET') {
        const rejectReason =
          sessionStatus.reason ||
          `Market is closed (${sessionStatus.sessionLabel}). Use Limit/Stop for AMO or enable Replay Mode.`;
        outcome = { ok: false, reason: rejectReason };
        return {
          paperOrderNotice: { kind: 'error', text: rejectReason, timestampMs: now },
        };
      }

      let marketPrice = underlyingSpot;
      const resolvedCurrency = order.currency ?? spec.currency;
      const resolvedExchange = order.exchange ?? spec.exchangeType;
      if (resolvedOptionDetails) {
        const optSnap = prev.isReplayActive
          ? undefined
          : resolveOptionQuoteSnapshot(prev.tickerSnapshots, resolvedOptionDetails);
        const effSpot =
          resolvedOptionDetails.entrySpotPrice && resolvedOptionDetails.entrySpotPrice > 0
            ? resolvedOptionDetails.entrySpotPrice
            : resolvedSpot && resolvedSpot > 0
              ? resolvedSpot
              : underlyingSpot;
        if (resolvedOptionDetails.lastExchangeQuote && resolvedOptionDetails.lastExchangeQuote > 0) {
          marketPrice = resolvedOptionDetails.lastExchangeQuote;
        } else if (optSnap?.lastPrice && optSnap.lastPrice > 0) {
          marketPrice = optSnap.lastPrice;
        } else if (effSpot > 0) {
          marketPrice = evaluateAnchoredOptionPrice(
            {
              ...resolvedOptionDetails,
              riskFreeRate:
                resolvedOptionDetails.riskFreeRate ?? (resolvedCurrency === 'INR' ? 0.07 : 0.045),
            },
            effSpot,
            now,
          ).currentMarkPrice;
        }
      }

      if (
        order.type !== 'MARKET' &&
        !(typeof order.price === 'number' && Number.isFinite(order.price) && order.price > 0)
      ) {
        outcome = { ok: false, reason: 'Limit and Stop orders require a positive price.' };
        return prev;
      }

      if (!(marketPrice > 0 && Number.isFinite(marketPrice))) {
        if (order.type === 'MARKET' && !(order.price && order.price > 0)) {
          outcome = { ok: false, reason: 'Unable to determine market price for this instrument.' };
          return {
            paperOrderNotice: { kind: 'error', text: outcome.reason!, timestampMs: now },
          };
        }
        marketPrice = order.price && order.price > 0 ? order.price : 0;
      }

      const targetPrice = order.price && order.price > 0 ? order.price : marketPrice;
      const qty = Math.max(spec.minStep, order.qty);

      const isMarket = order.type === 'MARKET';
      const isExecutableLimit =
        isSessionOpen &&
        order.type === 'LIMIT' &&
        marketPrice > 0 &&
        ((order.side === 'BUY' && targetPrice >= marketPrice) ||
          (order.side === 'SELL' && targetPrice <= marketPrice));

      if (isSessionOpen && (isMarket || isExecutableLimit)) {
        let fillPrice: number;
        if (isExecutableLimit) {
          // Marketable limit executes immediately at market (or better), never worse than the limit price
          if (
            !prev.isReplayActive &&
            !resolvedOptionDetails &&
            order.side === 'BUY' &&
            snap &&
            typeof (snap as any).askPrice === 'number' &&
            (snap as any).askPrice > 0
          ) {
            fillPrice = Math.min(targetPrice, (snap as any).askPrice);
          } else if (
            !prev.isReplayActive &&
            !resolvedOptionDetails &&
            order.side === 'SELL' &&
            snap &&
            typeof (snap as any).bidPrice === 'number' &&
            (snap as any).bidPrice > 0
          ) {
            fillPrice = Math.max(targetPrice, (snap as any).bidPrice);
          } else {
            fillPrice = marketPrice;
          }
        } else if (order.price && order.price > 0) {
          fillPrice = order.price;
        } else if (
          !prev.isReplayActive &&
          !resolvedOptionDetails &&
          order.side === 'BUY' &&
          snap &&
          typeof (snap as any).askPrice === 'number' &&
          (snap as any).askPrice > 0
        ) {
          fillPrice = (snap as any).askPrice;
        } else if (
          !prev.isReplayActive &&
          !resolvedOptionDetails &&
          order.side === 'SELL' &&
          snap &&
          typeof (snap as any).bidPrice === 'number' &&
          (snap as any).bidPrice > 0
        ) {
          fillPrice = (snap as any).bidPrice;
        } else {
          fillPrice = marketPrice;
        }

        const effSpotForAnchor =
          resolvedOptionDetails?.entrySpotPrice && resolvedOptionDetails.entrySpotPrice > 0
            ? resolvedOptionDetails.entrySpotPrice
            : resolvedSpot && resolvedSpot > 0
              ? resolvedSpot
              : resolvedOptionDetails?.strike || underlyingSpot;
        const entryFee = calculateOrderFees(effectiveSpec, order.side, fillPrice, qty, symbol, effSpotForAnchor);
        const normalizedOptionDetails = resolvedOptionDetails
          ? buildCalibratedOptionDetails(
              resolvedOptionDetails,
              effSpotForAnchor,
              fillPrice,
              now,
              resolvedCurrency,
              false,
            )
          : undefined;
        const initialMetrics = computePositionPnLMetrics(
          effectiveSpec,
          symbol,
          order.side,
          qty,
          multiplier,
          fillPrice,
          fillPrice,
          entryFee,
          prev.tickerSnapshots,
        );

        const orderAccountId: PaperAccountId = resolveDesktopPaperAccountId({
          instrumentId,
          symbol,
          currency: resolvedCurrency,
          exchange: resolvedExchange,
        });
        const newPos: PaperPosition = {
          id: `pos-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
          instrumentId,
          symbol,
          side: order.side,
          qty,
          entryPrice: fillPrice,
          entryTimeMs: now,
          stopLoss: order.stopLoss ?? null,
          takeProfit: order.takeProfit ?? null,
          currentPrice: fillPrice,
          unrealizedPnl: initialMetrics.netPnl,
          unrealizedPnlPercent: initialMetrics.pnlPercent,
          multiplier,
          isReplay: prev.isReplayActive,
          currency: resolvedCurrency,
          exchange: resolvedExchange,
          feesPaid: entryFee,
          optionDetails: normalizedOptionDetails,
          theta: normalizedOptionDetails?.theta,
          accountId: orderAccountId,
        };

        const filledOrder: PaperOrder = {
          id: `ord-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
          instrumentId,
          symbol,
          side: order.side,
          type: order.type,
          price: fillPrice,
          qty,
          status: 'FILLED',
          stopLoss: order.stopLoss ?? null,
          takeProfit: order.takeProfit ?? null,
          createdAtMs: now,
          filledAtMs: now,
          fillPrice,
          multiplier,
          isReplay: prev.isReplayActive,
          currency: resolvedCurrency,
          exchange: resolvedExchange,
          feesPaid: entryFee,
          optionDetails: normalizedOptionDetails,
          accountId: orderAccountId,
        };

        const nextPositions = [newPos, ...prev.paperPositions];
        const nextOrders = capPaperOrders([filledOrder, ...prev.paperOrders]);
        const baseTargetAcct =
          orderAccountId === prev.activePaperAccountId
            ? prev.paperAccount
            : (prev.paperAccountsById[orderAccountId] ?? prev.paperAccount);
        const acctCurr = baseTargetAcct.currency || getPaperAccountCurrency(orderAccountId);
        const feeInAcctCurr = convertAmountToAccountCurrency(entryFee, resolvedCurrency, acctCurr, prev.tickerSnapshots);
        const scopedPositions = nextPositions.filter((p) => resolveDesktopPaperAccountId(p) === orderAccountId);
        const totalUnrealizedAcct = sumPositionsUnrealizedInAccountCurrency(
          scopedPositions,
          acctCurr,
          prev.tickerSnapshots,
        );
        const updatedTargetAcct: PaperAccount = {
          ...baseTargetAcct,
          equity: baseTargetAcct.balance + totalUnrealizedAcct,
          totalFeesPaid: (baseTargetAcct.totalFeesPaid ?? 0) + feeInAcctCurr,
        };
        const nextAccountsById: Record<PaperAccountId, PaperAccount> = {
          ...prev.paperAccountsById,
          [orderAccountId]: updatedTargetAcct,
        };
        const nextActiveId = orderAccountId;
        const nextAccount = nextAccountsById[nextActiveId];
        persistPaperTrading(
          nextAccount,
          nextPositions,
          nextOrders,
          prev.paperTradeHistory,
          nextActiveId,
          nextAccountsById,
          now,
        );

        outcome = { ok: true, isAmo: false, orderId: filledOrder.id };

        return {
          paperPositions: nextPositions,
          paperOrders: nextOrders,
          activePaperAccountId: nextActiveId,
          paperAccountsById: nextAccountsById,
          paperAccountsUpdatedAtMs: now,
          paperAccount: nextAccount,
          paperOrderNotice: null,
        };
      }

      const restingOptionDetails = resolvedOptionDetails
        ? buildCalibratedOptionDetails(
            resolvedOptionDetails,
            resolvedOptionDetails.entrySpotPrice && resolvedOptionDetails.entrySpotPrice > 0
              ? resolvedOptionDetails.entrySpotPrice
              : underlyingSpot,
            marketPrice,
            now,
            resolvedCurrency,
            true,
          )
        : undefined;

      const restingAccountId: PaperAccountId = resolveDesktopPaperAccountId({
        instrumentId,
        symbol,
        currency: resolvedCurrency,
        exchange: resolvedExchange,
      });

      const isAmoOrder = !isSessionOpen;
      const stopLimitTrigger =
        order.type === 'STOP_LIMIT'
          ? order.stopPrice && order.stopPrice > 0
            ? order.stopPrice
            : targetPrice
          : null;

      const newOrder: PaperOrder = {
        id: `ord-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
        instrumentId,
        symbol,
        side: order.side,
        type: order.type,
        price: targetPrice,
        stopPrice: stopLimitTrigger,
        stopTriggered: false,
        qty,
        status: 'OPEN',
        stopLoss: order.stopLoss ?? null,
        takeProfit: order.takeProfit ?? null,
        createdAtMs: now,
        multiplier,
        isReplay: prev.isReplayActive,
        isAmo: isAmoOrder,
        currency: resolvedCurrency,
        exchange: resolvedExchange,
        optionDetails: restingOptionDetails,
        accountId: restingAccountId,
      };

      const nextOrders = capPaperOrders([newOrder, ...prev.paperOrders]);
      persistPaperTrading(
        prev.paperAccount,
        prev.paperPositions,
        nextOrders,
        prev.paperTradeHistory,
        prev.activePaperAccountId,
        prev.paperAccountsById,
        now,
      );

      if (isAmoOrder) {
        const amoMsg = 'AMO queued — will activate when market opens';
        outcome = { ok: true, isAmo: true, orderId: newOrder.id, message: amoMsg };
        return {
          paperOrders: nextOrders,
          paperAccountsUpdatedAtMs: now,
          paperOrderNotice: { kind: 'info', text: amoMsg, timestampMs: now },
        };
      }

      outcome = { ok: true, isAmo: false, orderId: newOrder.id };
      return {
        paperOrders: nextOrders,
        paperAccountsUpdatedAtMs: now,
        paperOrderNotice: null,
      };
    });
    return outcome;
  },

  closePaperPosition: (positionId, exitPriceOverride, reason = 'CLOSE_MARKET', nowMsOverride) => {
    let outcome: PaperOrderActionResult = { ok: true };
    set((prev) => {
      const pos = prev.paperPositions.find((p) => p.id === positionId);
      if (!pos) {
        outcome = { ok: false, reason: 'Position not found' };
        return {};
      }

      const lastCandle = prev.candles.length > 0 ? prev.candles[prev.candles.length - 1] : null;
      const inst = prev.instruments.find((i) => i.id === pos.instrumentId || i.symbol === pos.symbol);
      const snap = findBestTickerSnapshot(prev.tickerSnapshots, pos.instrumentId, pos.symbol, inst?.id);
      const matchingCandle =
        lastCandle && isCandleMatchingChart(lastCandle, pos.instrumentId, pos.symbol, inst?.id)
          ? lastCandle
          : null;
      const explicitCloseNow =
        typeof nowMsOverride === 'number' && Number.isFinite(nowMsOverride) && nowMsOverride > 0
          ? nowMsOverride
          : null;
      const now = explicitCloseNow ?? (prev.isReplayActive && matchingCandle ? matchingCandle.openTimeMs : Date.now());

      const closeSessionStatus = getMarketSessionStatus({
        symbol: pos.symbol,
        instrumentId: pos.instrumentId,
        provider: inst?.dataProvider || pos.exchange,
        exchange: pos.exchange,
        assetCategory: inst?.assetCategory,
        nowMs: now,
      });
      if (!prev.isReplayActive && !closeSessionStatus.isOpen && reason !== 'EXPIRED') {
        const rejectReason =
          closeSessionStatus.reason ||
          `Market is closed (${closeSessionStatus.sessionLabel}). Position cannot be closed at market outside trading hours.`;
        outcome = { ok: false, reason: rejectReason };
        return {
          paperOrderNotice: { kind: 'error', text: rejectReason, timestampMs: now },
        };
      }

      const { spec: effectiveSpec, multiplier: mult } = resolveEffectivePaperSpec({
        instrument: inst,
        symbol: pos.symbol,
        multiplierOverride: pos.multiplier,
        exchangeHint: pos.exchange,
        brokerProfile: pos.optionDetails ? 'AUTO' : prev.paperBrokerProfile,
        isOption: Boolean(pos.optionDetails),
      });
      const exitSide = pos.side === 'BUY' ? 'SELL' : 'BUY';

      let exitPrice: number;
      if (exitPriceOverride && Number.isFinite(exitPriceOverride) && exitPriceOverride > 0) {
        exitPrice = exitPriceOverride;
      } else if (pos.optionDetails) {
        const optSnap = prev.isReplayActive
          ? undefined
          : resolveOptionQuoteSnapshot(prev.tickerSnapshots, pos.optionDetails);
        const liveOptFallback =
          optSnap?.lastPrice && optSnap.lastPrice > 0
            ? optSnap.lastPrice
            : pos.currentPrice > 0
              ? pos.currentPrice
              : pos.entryPrice;
        if (
          !prev.isReplayActive &&
          exitSide === 'BUY' &&
          optSnap &&
          typeof (optSnap as any).askPrice === 'number' &&
          (optSnap as any).askPrice > 0
        ) {
          exitPrice = (optSnap as any).askPrice;
        } else if (
          !prev.isReplayActive &&
          exitSide === 'SELL' &&
          optSnap &&
          typeof (optSnap as any).bidPrice === 'number' &&
          (optSnap as any).bidPrice > 0
        ) {
          exitPrice = (optSnap as any).bidPrice;
        } else {
          exitPrice = liveOptFallback;
        }
      } else {
        const rawExit = prev.isReplayActive
          ? (matchingCandle?.close ?? pos.currentPrice)
          : (snap?.lastPrice ?? matchingCandle?.close ?? pos.currentPrice);
        if (
          !prev.isReplayActive &&
          exitSide === 'BUY' &&
          snap &&
          typeof (snap as any).askPrice === 'number' &&
          (snap as any).askPrice > 0
        ) {
          exitPrice = (snap as any).askPrice;
        } else if (
          !prev.isReplayActive &&
          exitSide === 'SELL' &&
          snap &&
          typeof (snap as any).bidPrice === 'number' &&
          (snap as any).bidPrice > 0
        ) {
          exitPrice = (snap as any).bidPrice;
        } else {
          exitPrice = rawExit;
        }
      }
      const underlyingSpotForFee = pos.optionDetails
        ? (prev.isReplayActive
            ? undefined
            : resolveUnderlyingSpotFromSnapshots(
                prev.tickerSnapshots,
                prev.instruments,
                pos.instrumentId,
                pos.symbol,
                pos.optionDetails,
              )) ?? pos.optionDetails.lastExchangeSpot ?? pos.optionDetails.entrySpotPrice
        : undefined;
      const exitFee = calculateOrderFees(effectiveSpec, exitSide, exitPrice, pos.qty, pos.symbol, underlyingSpotForFee);
      const totalFees = (pos.feesPaid ?? 0) + exitFee;

      const closeMetrics = computePositionPnLMetrics(
        effectiveSpec,
        pos.symbol,
        pos.side,
        pos.qty,
        mult,
        pos.entryPrice,
        exitPrice,
        totalFees,
        prev.tickerSnapshots,
      );
      const realizedPnl = closeMetrics.netPnl;
      const realizedPnlPercent = closeMetrics.pnlPercent;
      const posCurrency = pos.currency ?? effectiveSpec.currency;

      const posAccountId: PaperAccountId = resolveDesktopPaperAccountId({
        accountId: pos.accountId,
        instrumentId: pos.instrumentId,
        symbol: pos.symbol,
        currency: posCurrency,
        exchange: pos.exchange,
      });

      const tradeRecord: PaperTradeRecord = {
        id: `trd-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
        instrumentId: pos.instrumentId,
        symbol: pos.symbol,
        side: pos.side,
        qty: pos.qty,
        entryPrice: pos.entryPrice,
        exitPrice,
        entryTimeMs: pos.entryTimeMs,
        exitTimeMs: now,
        realizedPnl,
        realizedPnlPercent,
        reason,
        multiplier: mult,
        isReplay: pos.isReplay ?? prev.isReplayActive,
        stopLossPrice: pos.stopLoss ?? null,
        currency: posCurrency,
        exchange: pos.exchange ?? effectiveSpec.exchangeType,
        feesPaid: totalFees,
        optionDetails: pos.optionDetails,
        accountId: posAccountId,
      };

      const nextPositions = prev.paperPositions.filter((p) => p.id !== positionId);
      const nextHistory = capPaperTradeHistory([tradeRecord, ...prev.paperTradeHistory]);
      const basePosAccount =
        posAccountId === prev.activePaperAccountId
          ? prev.paperAccount
          : (prev.paperAccountsById[posAccountId] ?? prev.paperAccount);
      const acctCurr = basePosAccount.currency || getPaperAccountCurrency(posAccountId);
      const realizedInAcctCurr = convertAmountToAccountCurrency(
        realizedPnl,
        posCurrency,
        acctCurr,
        prev.tickerSnapshots,
      );
      const exitFeeInAcctCurr = convertAmountToAccountCurrency(
        exitFee,
        posCurrency,
        acctCurr,
        prev.tickerSnapshots,
      );
      const nextBalance = basePosAccount.balance + realizedInAcctCurr;
      const scopedPositions = nextPositions.filter((p) => resolveDesktopPaperAccountId(p) === posAccountId);
      const totalUnrealized = sumPositionsUnrealizedInAccountCurrency(
        scopedPositions,
        acctCurr,
        prev.tickerSnapshots,
      );
      const updatedPosAccount: PaperAccount = {
        ...basePosAccount,
        balance: nextBalance,
        equity: nextBalance + totalUnrealized,
        totalFeesPaid: (basePosAccount.totalFeesPaid ?? 0) + exitFeeInAcctCurr,
      };
      const nextAccountsById: Record<PaperAccountId, PaperAccount> = {
        ...prev.paperAccountsById,
        [posAccountId]: updatedPosAccount,
      };
      const nextAccount: PaperAccount = nextAccountsById[prev.activePaperAccountId] ?? updatedPosAccount;

      persistPaperTrading(
        nextAccount,
        nextPositions,
        prev.paperOrders,
        nextHistory,
        prev.activePaperAccountId,
        nextAccountsById,
        now,
      );
      smartDomAtmRuntimeMap.delete(positionId);

      // Update Prop-Firm Risk Manager daily realized PnL, trade count, and loss streak
      // (Strict isolation: historical Bar Replay closes never mutate live Risk Manager state!)
      let nextRiskState: RiskManagerState = prev.riskManagerState;
      let finalPositions = nextPositions;
      let finalOrders = prev.paperOrders;
      let finalHistory = nextHistory;
      let finalAccountsById: Record<PaperAccountId, PaperAccount> = { ...nextAccountsById };
      let finalAccount = nextAccount;
      if (!prev.isReplayActive && !pos.isReplay) {
        const todayUtc = getUtcTradingDayKey(now);
        const baseRisk =
          prev.riskManagerState.tradingDayUtc === todayUtc
            ? prev.riskManagerState
            : createInitialRiskManagerState(now);
        nextRiskState = {
          ...baseRisk,
          dailyRealizedPnl: Number((baseRisk.dailyRealizedPnl + realizedInAcctCurr).toFixed(2)),
          dailyTradeCount: baseRisk.dailyTradeCount + 1,
          consecutiveLosses: realizedInAcctCurr < 0 ? baseRisk.consecutiveLosses + 1 : 0,
        };
        if (prev.riskManagerConfig.enabled && !nextRiskState.locked) {
          const currSym = acctCurr === 'INR' ? '₹' : '$';
          const riskCheck = evaluateRiskManager(prev.riskManagerConfig, nextRiskState, totalUnrealized, currSym);
          if (riskCheck.breached) {
            nextRiskState = {
              ...nextRiskState,
              locked: true,
              breachCode: riskCheck.code,
              reason: riskCheck.reason,
              lockedAtMs: now,
            };
            const liveOpenPositions = finalPositions.filter((fp) => !fp.isReplay);
            if (riskCheck.shouldAutoFlatten && liveOpenPositions.length > 0) {
              let flatPnlAcct = 0;
              let streak = nextRiskState.consecutiveLosses;
              const flatRecords: PaperTradeRecord[] = [];
              const flattenedIds = new Set<string>();
              for (const fp of liveOpenPositions) {
                flattenedIds.add(fp.id);
                const fpAccountId: PaperAccountId = resolveDesktopPaperAccountId({
                  accountId: fp.accountId,
                  instrumentId: fp.instrumentId,
                  symbol: fp.symbol,
                  currency: fp.currency,
                  exchange: fp.exchange,
                });
                const fpBaseAcct = finalAccountsById[fpAccountId] ?? finalAccount;
                const fpAcctCurr = fpBaseAcct.currency || getPaperAccountCurrency(fpAccountId);
                const fpCurr = fp.currency ?? fpAcctCurr;
                const pnlInOwnAcct = convertAmountToAccountCurrency(
                  fp.unrealizedPnl,
                  fpCurr,
                  fpAcctCurr,
                  prev.tickerSnapshots,
                );
                const pnlInTriggerAcct = convertAmountToAccountCurrency(
                  fp.unrealizedPnl,
                  fpCurr,
                  acctCurr,
                  prev.tickerSnapshots,
                );
                finalAccountsById[fpAccountId] = {
                  ...fpBaseAcct,
                  balance: fpBaseAcct.balance + pnlInOwnAcct,
                };
                flatPnlAcct += pnlInTriggerAcct;
                streak = pnlInTriggerAcct < 0 ? streak + 1 : 0;
                flatRecords.push({
                  id: `trd-risk-${now}-${Math.random().toString(36).slice(2, 7)}`,
                  instrumentId: fp.instrumentId,
                  symbol: fp.symbol,
                  side: fp.side,
                  qty: fp.qty,
                  entryPrice: fp.entryPrice,
                  exitPrice: fp.currentPrice,
                  entryTimeMs: fp.entryTimeMs,
                  exitTimeMs: now,
                  realizedPnl: fp.unrealizedPnl,
                  realizedPnlPercent: fp.unrealizedPnlPercent,
                  reason: 'STOP_LOSS',
                  multiplier: fp.multiplier ?? 1,
                  isReplay: false,
                  currency: fpCurr,
                  exchange: fp.exchange,
                  feesPaid: fp.feesPaid ?? 0,
                  accountId: fpAccountId,
                });
                smartDomAtmRuntimeMap.delete(fp.id);
              }
              finalPositions = finalPositions.filter((fp) => !flattenedIds.has(fp.id));
              finalOrders = capPaperOrders(
                finalOrders.map((o) =>
                  o.status === 'OPEN' && !o.isReplay ? { ...o, status: 'CANCELLED' as const } : o,
                ),
              );
              finalHistory = capPaperTradeHistory([...flatRecords, ...finalHistory]);
              for (const accId of Object.keys(finalAccountsById) as PaperAccountId[]) {
                const a = finalAccountsById[accId];
                if (!a) continue;
                const aCurr = a.currency || getPaperAccountCurrency(accId);
                const remUnreal = sumPositionsUnrealizedInAccountCurrency(
                  finalPositions.filter((p) => resolveDesktopPaperAccountId(p) === accId),
                  aCurr,
                  prev.tickerSnapshots,
                );
                finalAccountsById[accId] = { ...a, equity: a.balance + remUnreal };
              }
              finalAccount = finalAccountsById[prev.activePaperAccountId] ?? finalAccount;
              nextRiskState = {
                ...nextRiskState,
                dailyRealizedPnl: Number((nextRiskState.dailyRealizedPnl + flatPnlAcct).toFixed(2)),
                dailyTradeCount: nextRiskState.dailyTradeCount + flatRecords.length,
                consecutiveLosses: streak,
              };
              persistPaperTrading(
                finalAccount,
                finalPositions,
                finalOrders,
                finalHistory,
                prev.activePaperAccountId,
                finalAccountsById,
                now,
              );
            }
          }
        }
        tryWriteLocalStorageJson('insiderview_risk_mgr_state_v1', nextRiskState);
      }

      const autoLoggedFromClose = appendAutoLoggedJournalEntries(
        prev.journalEntries,
        prev.journalAutoLog,
        acctCurr,
        finalHistory.slice(0, Math.max(1, finalHistory.length - prev.paperTradeHistory.length)),
      );

      outcome = { ok: true };
      return {
        paperPositions: finalPositions,
        paperOrders: finalOrders,
        paperTradeHistory: finalHistory,
        paperAccountsById: finalAccountsById,
        paperAccountsUpdatedAtMs: now,
        paperAccount: finalAccount,
        riskManagerState: nextRiskState,
        paperOrderNotice: null,
        ...(autoLoggedFromClose ? { journalEntries: autoLoggedFromClose } : {}),
      };
    });
    return outcome;
  },

  cancelPaperOrder: (orderId) =>
    set((prev) => {
      const nextOrders = prev.paperOrders.map((o) =>
        o.id === orderId ? { ...o, status: 'CANCELLED' as const } : o,
      );
      persistPaperTrading(
        prev.paperAccount,
        prev.paperPositions,
        nextOrders,
        prev.paperTradeHistory,
        prev.activePaperAccountId,
        prev.paperAccountsById,
      );
      return { paperOrders: nextOrders };
    }),

  updatePaperOrderPrice: (orderId, newPrice) =>
    set((prev) => {
      if (typeof newPrice !== 'number' || !Number.isFinite(newPrice) || newPrice <= 0) {
        return {};
      }
      const clamped = Math.max(0.000001, newPrice);
      const nextOrders = prev.paperOrders.map((o) =>
        o.id === orderId ? { ...o, price: clamped } : o,
      );
      persistPaperTrading(
        prev.paperAccount,
        prev.paperPositions,
        nextOrders,
        prev.paperTradeHistory,
        prev.activePaperAccountId,
        prev.paperAccountsById,
      );
      return { paperOrders: nextOrders };
    }),

  updatePaperOrderSlTp: (orderId, stopLoss, takeProfit) =>
    set((prev) => {
      const nextOrders = prev.paperOrders.map((o) =>
        o.id === orderId
          ? {
              ...o,
              stopLoss: stopLoss !== undefined ? stopLoss : o.stopLoss,
              takeProfit: takeProfit !== undefined ? takeProfit : o.takeProfit,
            }
          : o,
      );
      persistPaperTrading(
        prev.paperAccount,
        prev.paperPositions,
        nextOrders,
        prev.paperTradeHistory,
        prev.activePaperAccountId,
        prev.paperAccountsById,
      );
      return { paperOrders: nextOrders };
    }),

  updatePaperPositionSlTp: (positionId, stopLoss, takeProfit) =>
    set((prev) => {
      const nextPositions = prev.paperPositions.map((p) =>
        p.id === positionId
          ? {
              ...p,
              stopLoss: stopLoss !== undefined ? stopLoss : p.stopLoss,
              takeProfit: takeProfit !== undefined ? takeProfit : p.takeProfit,
            }
          : p,
      );
      persistPaperTrading(
        prev.paperAccount,
        nextPositions,
        prev.paperOrders,
        prev.paperTradeHistory,
        prev.activePaperAccountId,
        prev.paperAccountsById,
      );
      return { paperPositions: nextPositions };
    }),

  switchPaperAccount: (accountId: PaperAccountId) =>
    set((prev) => {
      const targetId: PaperAccountId = normalizePaperAccountId(accountId);
      const baseAcct =
        prev.paperAccountsById[targetId] ??
        (getPaperAccountCurrency(targetId) === 'INR' ? DEFAULT_NSE_PAPER_ACCOUNT : DEFAULT_PAPER_ACCOUNT);
      const scopedPositions = prev.paperPositions.filter((p) => resolveDesktopPaperAccountId(p) === targetId);
      const totalUnrealized = sumPositionsUnrealizedInAccountCurrency(
        scopedPositions,
        baseAcct.currency,
        prev.tickerSnapshots,
      );
      const nextAcct: PaperAccount = {
        ...baseAcct,
        equity: baseAcct.balance + totalUnrealized,
      };
      const nextMap: Record<PaperAccountId, PaperAccount> = {
        ...prev.paperAccountsById,
        [targetId]: nextAcct,
      };
      persistPaperTrading(
        nextAcct,
        prev.paperPositions,
        prev.paperOrders,
        prev.paperTradeHistory,
        targetId,
        nextMap,
        prev.paperAccountsUpdatedAtMs,
      );
      return {
        activePaperAccountId: targetId,
        paperAccountsById: nextMap,
        paperAccount: nextAcct,
      };
    }),

  resetPaperAccount: (initialBalance, accountId) =>
    set((prev) => {
      const targetId: PaperAccountId = accountId ?? prev.activePaperAccountId;
      const targetCurrency = getPaperAccountCurrency(targetId);
      const defaultBal =
        typeof initialBalance === 'number' && Number.isFinite(initialBalance)
          ? initialBalance
          : getPaperAccountDefaultBalance(targetId);
      const now = Date.now();
      smartDomAtmRuntimeMap.clear();
      const resetAcct: PaperAccount = {
        initialBalance: defaultBal,
        balance: defaultBal,
        equity: defaultBal,
        currency: targetCurrency,
      };
      const nextPositions = prev.paperPositions.filter((p) => resolveDesktopPaperAccountId(p) !== targetId);
      const nextOrders = prev.paperOrders.filter((o) => resolveDesktopPaperAccountId(o) !== targetId);
      const nextHistory = prev.paperTradeHistory.filter((h) => resolveDesktopPaperAccountId(h) !== targetId);
      const nextMap: Record<PaperAccountId, PaperAccount> = {
        ...prev.paperAccountsById,
        [targetId]: resetAcct,
      };
      const activeAcct = nextMap[prev.activePaperAccountId];
      persistPaperTrading(activeAcct, nextPositions, nextOrders, nextHistory, prev.activePaperAccountId, nextMap, now);
      return {
        paperAccount: activeAcct,
        paperAccountsById: nextMap,
        paperAccountsUpdatedAtMs: now,
        paperPositions: nextPositions,
        paperOrders: nextOrders,
        paperTradeHistory: nextHistory,
      };
    }),

  setPaperAccountBalance: (newBalance: number, accountId) =>
    set((prev) => {
      const targetId: PaperAccountId = accountId ?? prev.activePaperAccountId;
      const baseAcct =
        targetId === prev.activePaperAccountId
          ? prev.paperAccount
          : (prev.paperAccountsById[targetId] ?? prev.paperAccount);
      const fallbackVal = getPaperAccountDefaultBalance(targetId);
      const clamped = Math.max(1, Math.min(100_000_000, Number.isFinite(newBalance) ? newBalance : fallbackVal));
      const diff = clamped - baseAcct.balance;
      const now = Date.now();
      const updatedAcct: PaperAccount = {
        ...baseAcct,
        balance: clamped,
        equity: baseAcct.equity + diff,
        initialBalance: clamped,
      };
      const nextMap: Record<PaperAccountId, PaperAccount> = {
        ...prev.paperAccountsById,
        [targetId]: updatedAcct,
      };
      const activeAcct = nextMap[prev.activePaperAccountId];
      persistPaperTrading(
        activeAcct,
        prev.paperPositions,
        prev.paperOrders,
        prev.paperTradeHistory,
        prev.activePaperAccountId,
        nextMap,
        now,
      );
      return {
        paperAccount: activeAcct,
        paperAccountsById: nextMap,
        paperAccountsUpdatedAtMs: now,
      };
    }),

  evaluatePaperOrdersAndPositions: (priceOrCandle, timeMs, targetKey) =>
    set((prev) => {
      if (!hasPaperEvaluationTargetsForTick(prev, targetKey)) {
        return {};
      }
      let openPrice: number;
      let hasCandleOpen = false;
      let closePrice: number;
      let highPrice: number;
      let lowPrice: number;

      if (typeof priceOrCandle === 'number') {
        if (!priceOrCandle || !Number.isFinite(priceOrCandle) || priceOrCandle <= 0) return {};
        openPrice = priceOrCandle;
        closePrice = priceOrCandle;
        highPrice = priceOrCandle;
        lowPrice = priceOrCandle;
      } else if (priceOrCandle && typeof priceOrCandle === 'object') {
        closePrice = priceOrCandle.close;
        highPrice = Number.isFinite(priceOrCandle.high) ? priceOrCandle.high : priceOrCandle.close;
        lowPrice = Number.isFinite(priceOrCandle.low) ? priceOrCandle.low : priceOrCandle.close;
        if (typeof priceOrCandle.open === 'number' && Number.isFinite(priceOrCandle.open) && priceOrCandle.open > 0) {
          openPrice = priceOrCandle.open;
          hasCandleOpen = true;
        } else {
          openPrice = closePrice;
        }
        if (!Number.isFinite(closePrice) || closePrice <= 0) return {};
      } else {
        return {};
      }

      const now = timeMs ?? Date.now();
      const effectiveTickTarget = targetKey || prev.selectedInstrumentId || prev.selectedSymbol;
      const isDirectOptionTick = Boolean(effectiveTickTarget && isOptionSymbolLike(effectiveTickTarget));
      const isReplay = Boolean(prev.isReplayActive);

      let positionsChanged = false;
      let persistentPaperChanged = false;
      let ordersChanged = false;
      let liveOrdersChanged = false;
      let liveOrdersPersistentChanged = false;
      const acctCurr = prev.paperAccount.currency || 'USD';
      const balanceDeltaByAcct: Partial<Record<PaperAccountId, number>> = {};
      const feeDeltaByAcct: Partial<Record<PaperAccountId, number>> = {};
      const affectedAccountIds = new Set<PaperAccountId>();
      const creditAccountDelta = (
        acctId: PaperAccountId,
        pnlAmount: number,
        feeAmount: number,
        itemCurrency: string,
      ) => {
        const targetAcct =
          acctId === prev.activePaperAccountId
            ? prev.paperAccount
            : (prev.paperAccountsById[acctId] ?? prev.paperAccount);
        const targetCurr = targetAcct.currency || getPaperAccountCurrency(acctId);
        if (pnlAmount !== 0) {
          const pnlConv = convertAmountToAccountCurrency(pnlAmount, itemCurrency, targetCurr, prev.tickerSnapshots);
          balanceDeltaByAcct[acctId] = (balanceDeltaByAcct[acctId] ?? 0) + pnlConv;
        }
        if (feeAmount !== 0) {
          const feeConv = convertAmountToAccountCurrency(feeAmount, itemCurrency, targetCurr, prev.tickerSnapshots);
          feeDeltaByAcct[acctId] = (feeDeltaByAcct[acctId] ?? 0) + feeConv;
        }
        affectedAccountIds.add(acctId);
      };

      const newHistory: PaperTradeRecord[] = [];
      const remainingPositions: PaperPosition[] = [];
      let updatedOrders = prev.paperOrders;
      const ensureMutableOrders = () => {
        if (updatedOrders === prev.paperOrders) {
          updatedOrders = prev.paperOrders.slice();
        }
        return updatedOrders;
      };

      // 1. Evaluate open orders (strictly isolated by isReplay flag)
      for (let i = 0; i < updatedOrders.length; i++) {
        const order = updatedOrders[i];
        if (order.status !== 'OPEN') continue;
        if (Boolean(order.isReplay) !== isReplay) continue;
        if (isReplay && Number.isFinite(order.createdAtMs) && now < order.createdAtMs) continue;
        if (
          !doesPaperItemMatchTickTarget(
            targetKey,
            order.instrumentId,
            order.symbol,
            order.optionDetails,
            prev.selectedInstrumentId,
            prev.selectedSymbol,
          )
        ) {
          continue;
        }
        const orderInst = prev.instruments.find(
          (ins) => ins.id === order.instrumentId || ins.symbol === order.symbol,
        );
        if (!isReplay) {
          const orderSession = getMarketSessionStatus({
            symbol: order.symbol,
            instrumentId: order.instrumentId,
            provider: orderInst?.dataProvider || order.exchange,
            exchange: order.exchange,
            assetCategory: orderInst?.assetCategory,
            nowMs: now,
          });
          if (!orderSession.isOpen) {
            continue;
          }
        }

        let evalOpen = openPrice;
        let evalClose = closePrice;
        let evalHigh = highPrice;
        let evalLow = lowPrice;
        if (order.optionDetails && !isDirectOptionTick) {
          const optAtClose = evaluateAnchoredOptionPrice(
            order.optionDetails,
            closePrice,
            now,
            order.optionDetails.lastExchangeQuote,
            order.createdAtMs,
          ).currentMarkPrice;
          const optAtLow =
            lowPrice === closePrice
              ? optAtClose
              : evaluateAnchoredOptionPrice(
                  order.optionDetails,
                  lowPrice,
                  now,
                  order.optionDetails.lastExchangeQuote,
                  order.createdAtMs,
                ).currentMarkPrice;
          const optAtHigh =
            highPrice === closePrice
              ? optAtClose
              : evaluateAnchoredOptionPrice(
                  order.optionDetails,
                  highPrice,
                  now,
                  order.optionDetails.lastExchangeQuote,
                  order.createdAtMs,
                ).currentMarkPrice;
          evalOpen = optAtClose;
          evalClose = optAtClose;
          evalLow = Math.min(optAtClose, optAtLow, optAtHigh);
          evalHigh = Math.max(optAtClose, optAtLow, optAtHigh);
        }

        let shouldFill = false;
        let stopTriggeredNow = false;
        let fillPx = order.price;
        if (order.type === 'LIMIT') {
          if (order.side === 'BUY' && evalLow <= order.price) {
            shouldFill = true;
            if (hasCandleOpen && !order.optionDetails) {
              fillPx = Math.min(evalOpen, order.price);
            }
          }
          if (order.side === 'SELL' && evalHigh >= order.price) {
            shouldFill = true;
            if (hasCandleOpen && !order.optionDetails) {
              fillPx = Math.max(evalOpen, order.price);
            }
          }
        } else if (order.type === 'STOP') {
          if (order.side === 'BUY' && evalHigh >= order.price) {
            shouldFill = true;
            if (hasCandleOpen && !order.optionDetails) {
              fillPx = Math.max(evalOpen, order.price);
            }
          }
          if (order.side === 'SELL' && evalLow <= order.price) {
            shouldFill = true;
            if (hasCandleOpen && !order.optionDetails) {
              fillPx = Math.min(evalOpen, order.price);
            }
          }
        } else if (order.type === 'STOP_LIMIT') {
          const triggerPx =
            typeof order.stopPrice === 'number' && Number.isFinite(order.stopPrice) && order.stopPrice > 0
              ? order.stopPrice
              : order.price;
          const wasTriggered = Boolean(order.stopTriggered);
          const isTriggered =
            wasTriggered ||
            (order.side === 'BUY' ? evalHigh >= triggerPx : evalLow <= triggerPx);
          if (isTriggered) {
            if (!wasTriggered) stopTriggeredNow = true;
            if (wasTriggered) {
              // Already armed on an earlier bar — behaves as resting LIMIT order
              if (order.side === 'BUY' && evalLow <= order.price) {
                shouldFill = true;
                if (hasCandleOpen && !order.optionDetails) {
                  fillPx = Math.min(evalOpen, order.price);
                }
              }
              if (order.side === 'SELL' && evalHigh >= order.price) {
                shouldFill = true;
                if (hasCandleOpen && !order.optionDetails) {
                  fillPx = Math.max(evalOpen, order.price);
                }
              }
            } else {
              // Triggered on THIS bar: prevent false pre-breakout fills by verifying limit is
              // reachable from the trigger level toward the close
              if (order.side === 'BUY' && (order.price >= triggerPx || evalClose <= order.price)) {
                shouldFill = true;
                if (hasCandleOpen && !order.optionDetails && evalOpen >= triggerPx && evalOpen <= order.price) {
                  fillPx = evalOpen;
                } else {
                  fillPx = order.price >= triggerPx ? Math.min(order.price, Math.max(triggerPx, evalOpen)) : order.price;
                }
              }
              if (order.side === 'SELL' && (order.price <= triggerPx || evalClose >= order.price)) {
                shouldFill = true;
                if (hasCandleOpen && !order.optionDetails && evalOpen <= triggerPx && evalOpen >= order.price) {
                  fillPx = evalOpen;
                } else {
                  fillPx = order.price <= triggerPx ? Math.max(order.price, Math.min(triggerPx, evalOpen)) : order.price;
                }
              }
            }
          }
        }

        if (!shouldFill && stopTriggeredNow) {
          ordersChanged = true;
          persistentPaperChanged = true;
          ensureMutableOrders()[i] = { ...order, stopTriggered: true };
        }

        if (shouldFill) {
          ordersChanged = true;
          persistentPaperChanged = true;
          ensureMutableOrders()[i] = {
            ...order,
            status: 'FILLED',
            filledAtMs: now,
            fillPrice: fillPx,
            ...(stopTriggeredNow ? { stopTriggered: true } : {}),
          };
          const inst = orderInst;
          const { spec, multiplier: mult } = resolveEffectivePaperSpec({
            instrument: inst,
            symbol: order.symbol,
            multiplierOverride: order.multiplier,
            exchangeHint: order.exchange,
            brokerProfile: order.optionDetails ? 'AUTO' : prev.paperBrokerProfile,
            isOption: Boolean(order.optionDetails),
          });
          const knownUndSpot = order.optionDetails
            ? (isReplay
                ? undefined
                : resolveUnderlyingSpotFromSnapshots(
                    prev.tickerSnapshots,
                    prev.instruments,
                    order.instrumentId,
                    order.symbol,
                    order.optionDetails,
                  ))
            : undefined;
          const optionFeeSpot = order.optionDetails
            ? isDirectOptionTick
              ? (knownUndSpot ?? order.optionDetails.lastExchangeSpot ?? order.optionDetails.entrySpotPrice)
              : closePrice
            : undefined;
          const isMakerOrder = order.type === 'LIMIT' || order.type === 'STOP_LIMIT';
          const entryFee = calculateOrderFees(
            spec,
            order.side,
            fillPx,
            order.qty,
            order.symbol,
            optionFeeSpot,
            isMakerOrder,
          );
          const fillCurrency = order.currency ?? spec.currency;
          const orderAccountId: PaperAccountId = resolveDesktopPaperAccountId({
            accountId: order.accountId,
            instrumentId: order.instrumentId,
            symbol: order.symbol,
            currency: fillCurrency,
            exchange: order.exchange,
          });
          creditAccountDelta(orderAccountId, 0, entryFee, fillCurrency);
          let pnl: number;
          let pnlPct: number;
          if (order.optionDetails) {
            pnl =
              order.side === 'BUY'
                ? (evalClose - fillPx) * order.qty * mult - entryFee
                : (fillPx - evalClose) * order.qty * mult - entryFee;
            pnlPct = fillPx > 0 ? (pnl / (fillPx * order.qty * mult)) * 100 : 0;
          } else {
            const pnlCalc = computePositionPnLMetrics(
              spec,
              order.symbol,
              order.side,
              order.qty,
              mult,
              fillPx,
              evalClose,
              entryFee,
              prev.tickerSnapshots,
            );
            pnl = pnlCalc.netPnl;
            pnlPct = pnlCalc.pnlPercent;
          }
          const enrichedOptionDetails = order.optionDetails
            ? buildCalibratedOptionDetails(
                order.optionDetails,
                isDirectOptionTick
                  ? (knownUndSpot ?? order.optionDetails.lastExchangeSpot ?? order.optionDetails.entrySpotPrice ?? 0)
                  : closePrice,
                evalClose,
                now,
                fillCurrency,
                false,
              )
            : undefined;

          remainingPositions.push({
            id: `pos-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
            instrumentId: order.instrumentId,
            symbol: order.symbol,
            side: order.side,
            qty: order.qty,
            entryPrice: fillPx,
            entryTimeMs: now,
            stopLoss: order.stopLoss ?? null,
            takeProfit: order.takeProfit ?? null,
            currentPrice: evalClose,
            unrealizedPnl: pnl,
            unrealizedPnlPercent: pnlPct,
            multiplier: mult,
            isReplay: order.isReplay ?? isReplay,
            currency: fillCurrency,
            exchange: order.exchange ?? spec.exchangeType,
            feesPaid: entryFee,
            optionDetails: enrichedOptionDetails,
            theta: enrichedOptionDetails?.theta,
            accountId: orderAccountId,
          });
          positionsChanged = true;
        }
      }

      // 2. Evaluate existing positions (strictly isolated by isReplay flag)
      for (const pos of prev.paperPositions) {
        if (Boolean(pos.isReplay) !== isReplay) {
          remainingPositions.push(pos);
          continue;
        }
        if (isReplay && Number.isFinite(pos.entryTimeMs) && now < pos.entryTimeMs) {
          remainingPositions.push(pos);
          continue;
        }
        if (
          !doesPaperItemMatchTickTarget(
            targetKey,
            pos.instrumentId,
            pos.symbol,
            pos.optionDetails,
            prev.selectedInstrumentId,
            prev.selectedSymbol,
          )
        ) {
          remainingPositions.push(pos);
          continue;
        }

        const inst = prev.instruments.find((ins) => ins.id === pos.instrumentId || ins.symbol === pos.symbol);
        if (!isReplay) {
          const posSession = getMarketSessionStatus({
            symbol: pos.symbol,
            instrumentId: pos.instrumentId,
            provider: inst?.dataProvider || pos.exchange,
            exchange: pos.exchange,
            assetCategory: inst?.assetCategory,
            nowMs: now,
          });
          if (!posSession.isOpen) {
            remainingPositions.push(pos);
            continue;
          }
        }
        const { spec, multiplier: mult } = resolveEffectivePaperSpec({
          instrument: inst,
          symbol: pos.symbol,
          multiplierOverride: pos.multiplier,
          exchangeHint: pos.exchange,
          brokerProfile: pos.optionDetails ? 'AUTO' : prev.paperBrokerProfile,
          isOption: Boolean(pos.optionDetails),
        });
        const posAccountId: PaperAccountId = resolveDesktopPaperAccountId({
          accountId: pos.accountId,
          instrumentId: pos.instrumentId,
          symbol: pos.symbol,
          currency: pos.currency ?? spec.currency,
          exchange: pos.exchange,
        });

        // Check Options Theta Decay & Dynamic Pricing
        if (pos.optionDetails) {
          let currentOptPrice: number;
          let optLowPrice: number;
          let optHighPrice: number;
          let nextTheta = pos.theta;
          let isExpired = now >= pos.optionDetails.expiryMs;
          let nextOptDetails = pos.optionDetails;
          let optionFeeSpot: number | undefined;

          if (isDirectOptionTick) {
            currentOptPrice = closePrice;
            optLowPrice = lowPrice;
            optHighPrice = highPrice;
            const liveUndSpot = isReplay
              ? undefined
              : resolveUnderlyingSpotFromSnapshots(
                  prev.tickerSnapshots,
                  prev.instruments,
                  pos.instrumentId,
                  pos.symbol,
                  pos.optionDetails,
                );
            const effectiveSpot = liveUndSpot ?? pos.optionDetails.lastExchangeSpot ?? pos.optionDetails.entrySpotPrice;
            optionFeeSpot = effectiveSpot;
            if (isExpired) {
              if (effectiveSpot && effectiveSpot > 0) {
                const intrinsicRes = evaluateOptionWithDecay(pos.optionDetails, effectiveSpot, now);
                currentOptPrice = intrinsicRes.currentMarkPrice;
                optLowPrice = currentOptPrice;
                optHighPrice = currentOptPrice;
              }
            } else {
              if (effectiveSpot && effectiveSpot > 0) {
                const bsAtOptionTick = evaluateOptionWithDecay(
                  {
                    ...pos.optionDetails,
                    riskFreeRate: pos.optionDetails.riskFreeRate ?? (pos.currency === 'INR' ? 0.07 : 0.045),
                  },
                  effectiveSpot,
                  now,
                );
                if (Number.isFinite(bsAtOptionTick.greeks.theta)) {
                  nextTheta = bsAtOptionTick.greeks.theta;
                }
              } else if (nextTheta !== undefined) {
                nextTheta = normalizeSignedOptionTheta(nextTheta);
              }
              nextOptDetails = {
                ...pos.optionDetails,
                lastExchangeQuote: closePrice,
                lastExchangeQuoteAtMs: now,
                lastExchangeSpot:
                  liveUndSpot && liveUndSpot > 0 ? liveUndSpot : pos.optionDetails.lastExchangeSpot,
                theta: nextTheta ?? pos.optionDetails.theta,
              };
            }
          } else {
            optionFeeSpot = closePrice;
            const optInput = {
              ...pos.optionDetails,
              riskFreeRate: pos.optionDetails.riskFreeRate ?? (pos.currency === 'INR' ? 0.07 : 0.045),
            };
            const optResult = evaluateAnchoredOptionPrice(
              optInput,
              closePrice,
              now,
              pos.entryPrice,
              pos.entryTimeMs,
            );
            currentOptPrice = optResult.currentMarkPrice;
            isExpired = optResult.isExpired;
            nextTheta = optResult.greeks.theta;
            if (!isExpired && (lowPrice !== closePrice || highPrice !== closePrice)) {
              const optAtLow = evaluateAnchoredOptionPrice(
                optInput,
                lowPrice,
                now,
                pos.entryPrice,
                pos.entryTimeMs,
              ).currentMarkPrice;
              const optAtHigh = evaluateAnchoredOptionPrice(
                optInput,
                highPrice,
                now,
                pos.entryPrice,
                pos.entryTimeMs,
              ).currentMarkPrice;
              optLowPrice = Math.min(currentOptPrice, optAtLow, optAtHigh);
              optHighPrice = Math.max(currentOptPrice, optAtLow, optAtHigh);
            } else {
              optLowPrice = currentOptPrice;
              optHighPrice = currentOptPrice;
            }
          }

          const optSlTp = !isExpired
            ? evaluateOptionSlTpTrigger(
                pos.side,
                pos.stopLoss,
                pos.takeProfit,
                currentOptPrice,
                optLowPrice,
                optHighPrice,
              )
            : null;

          if (isExpired || optSlTp) {
            const settlePrice = optSlTp ? optSlTp.exitPrice : currentOptPrice;
            const settleReason = optSlTp ? optSlTp.reason : ('EXPIRED' as const);
            const exitSide = pos.side === 'BUY' ? 'SELL' : 'BUY';
            const exitFee = isExpired && settlePrice <= 0.05
              ? 0
              : calculateOrderFees(spec, exitSide, settlePrice, pos.qty, pos.symbol, optionFeeSpot);
            const totalFees = (pos.feesPaid ?? 0) + exitFee;
            const settledPnl =
              pos.side === 'BUY'
                ? (settlePrice - pos.entryPrice) * pos.qty * mult - totalFees
                : (pos.entryPrice - settlePrice) * pos.qty * mult - totalFees;
            const settledPnlPct =
              pos.entryPrice > 0 ? (settledPnl / (pos.entryPrice * pos.qty * mult)) * 100 : 0;

            positionsChanged = true;
            persistentPaperChanged = true;
            const posCurr = pos.currency ?? spec.currency;
            creditAccountDelta(posAccountId, settledPnl, exitFee, posCurr);
            newHistory.push({
              id: `trd-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
              instrumentId: pos.instrumentId,
              symbol: pos.symbol,
              side: pos.side,
              qty: pos.qty,
              entryPrice: pos.entryPrice,
              exitPrice: settlePrice,
              entryTimeMs: pos.entryTimeMs,
              exitTimeMs: now,
              realizedPnl: settledPnl,
              realizedPnlPercent: settledPnlPct,
              reason: settleReason,
              multiplier: mult,
              isReplay: pos.isReplay ?? isReplay,
              currency: posCurr,
              exchange: pos.exchange ?? spec.exchangeType,
              feesPaid: totalFees,
              optionDetails: nextOptDetails,
              accountId: posAccountId,
            });
            continue;
          }

          const optPnl =
            pos.side === 'BUY'
              ? (currentOptPrice - pos.entryPrice) * pos.qty * mult - (pos.feesPaid ?? 0)
              : (pos.entryPrice - currentOptPrice) * pos.qty * mult - (pos.feesPaid ?? 0);
          const optPnlPct =
            pos.entryPrice > 0 ? (optPnl / (pos.entryPrice * pos.qty * mult)) * 100 : 0;

          if (
            pos.currentPrice !== currentOptPrice ||
            pos.unrealizedPnl !== optPnl ||
            pos.multiplier !== mult ||
            pos.theta !== nextTheta ||
            pos.optionDetails.lastExchangeQuote !== nextOptDetails.lastExchangeQuote ||
            pos.optionDetails.lastExchangeSpot !== nextOptDetails.lastExchangeSpot
          ) {
            positionsChanged = true;
            affectedAccountIds.add(posAccountId);
          }
          remainingPositions.push({
            ...pos,
            currentPrice: currentOptPrice,
            unrealizedPnl: optPnl,
            unrealizedPnlPercent: optPnlPct,
            multiplier: mult,
            theta: nextTheta,
            optionDetails: nextOptDetails,
            accountId: posAccountId,
          });
          continue;
        }

        let closedReason: 'STOP_LOSS' | 'TAKE_PROFIT' | null = null;
        let exitPrice = closePrice;

        if (pos.side === 'BUY') {
          // Check open-gap SL/TP priority first when full OHLC candle open is provided
          if (hasCandleOpen && pos.stopLoss && openPrice <= pos.stopLoss) {
            closedReason = 'STOP_LOSS';
            exitPrice = openPrice;
          } else if (hasCandleOpen && pos.takeProfit && openPrice >= pos.takeProfit) {
            closedReason = 'TAKE_PROFIT';
            exitPrice = openPrice;
          } else if (pos.stopLoss && lowPrice <= pos.stopLoss) {
            closedReason = 'STOP_LOSS';
            exitPrice = pos.stopLoss;
          } else if (pos.takeProfit && highPrice >= pos.takeProfit) {
            closedReason = 'TAKE_PROFIT';
            exitPrice = pos.takeProfit;
          }
        } else {
          if (hasCandleOpen && pos.stopLoss && openPrice >= pos.stopLoss) {
            closedReason = 'STOP_LOSS';
            exitPrice = openPrice;
          } else if (hasCandleOpen && pos.takeProfit && openPrice <= pos.takeProfit) {
            closedReason = 'TAKE_PROFIT';
            exitPrice = openPrice;
          } else if (pos.stopLoss && highPrice >= pos.stopLoss) {
            closedReason = 'STOP_LOSS';
            exitPrice = pos.stopLoss;
          } else if (pos.takeProfit && lowPrice <= pos.takeProfit) {
            closedReason = 'TAKE_PROFIT';
            exitPrice = pos.takeProfit;
          }
        }

        if (closedReason) {
          positionsChanged = true;
          persistentPaperChanged = true;
          smartDomAtmRuntimeMap.delete(pos.id);
          const exitSide = pos.side === 'BUY' ? 'SELL' : 'BUY';
          const exitFee = calculateOrderFees(spec, exitSide, exitPrice, pos.qty, pos.symbol);
          const totalFees = (pos.feesPaid ?? 0) + exitFee;
          const settledMetrics = computePositionPnLMetrics(
            spec,
            pos.symbol,
            pos.side,
            pos.qty,
            mult,
            pos.entryPrice,
            exitPrice,
            totalFees,
            prev.tickerSnapshots,
          );
          const posCurr = pos.currency ?? spec.currency;
          creditAccountDelta(posAccountId, settledMetrics.netPnl, exitFee, posCurr);

          newHistory.push({
            id: `trd-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
            instrumentId: pos.instrumentId,
            symbol: pos.symbol,
            side: pos.side,
            qty: pos.qty,
            entryPrice: pos.entryPrice,
            exitPrice,
            entryTimeMs: pos.entryTimeMs,
            exitTimeMs: now,
            realizedPnl: settledMetrics.netPnl,
            realizedPnlPercent: settledMetrics.pnlPercent,
            reason: closedReason,
            multiplier: mult,
            isReplay: pos.isReplay ?? isReplay,
            stopLossPrice: pos.stopLoss ?? null,
            currency: posCurr,
            exchange: pos.exchange ?? spec.exchangeType,
            feesPaid: totalFees,
            optionDetails: pos.optionDetails,
            accountId: posAccountId,
          });
        } else {
          // Run ATAS Smart DOM ATM Strategy (Auto-Breakeven, Trailing Stop, Partial Take-Profit)
          let effectivePos = pos;
          if (prev.smartDomAtmConfig.enabled && !pos.optionDetails) {
            const instForAtm = prev.instruments.find(
              (ins) => ins.id === pos.instrumentId || ins.symbol === pos.symbol,
            );
            const atmPipSize =
              instForAtm?.pipSize && instForAtm.pipSize > 0
                ? instForAtm.pipSize
                : pos.symbol.toUpperCase().includes('BTC')
                  ? 0.5
                  : pos.entryPrice >= 100
                    ? 0.05
                    : 0.0001;
            const atmEval = evaluateAtmPositionUpdate(
              {
                side: pos.side,
                entryPrice: pos.entryPrice,
                qty: pos.qty,
                stopLoss: pos.stopLoss ?? null,
                stepSize: spec.minStep,
              },
              closePrice,
              atmPipSize,
              prev.smartDomAtmConfig,
              smartDomAtmRuntimeMap.get(pos.id) ?? null,
            );
            smartDomAtmRuntimeMap.set(pos.id, atmEval.nextRuntime);

            if (atmEval.slChanged && atmEval.nextStopLoss !== null) {
              effectivePos = { ...effectivePos, stopLoss: atmEval.nextStopLoss };
              positionsChanged = true;
              persistentPaperChanged = true;
            }
            if (atmEval.partialCloseQty > 0 && atmEval.partialCloseQty < effectivePos.qty) {
              persistentPaperChanged = true;
              const prevQty = effectivePos.qty;
              const closedEntryFee =
                prevQty > 0
                  ? Number(((effectivePos.feesPaid ?? 0) * (atmEval.partialCloseQty / prevQty)).toFixed(4))
                  : 0;
              const exitSide = effectivePos.side === 'BUY' ? 'SELL' : 'BUY';
              const partialFee = calculateOrderFees(spec, exitSide, closePrice, atmEval.partialCloseQty, effectivePos.symbol);
              const partialTotalFees = closedEntryFee + partialFee;
              const partialMetrics = computePositionPnLMetrics(
                spec,
                effectivePos.symbol,
                effectivePos.side,
                atmEval.partialCloseQty,
                mult,
                effectivePos.entryPrice,
                closePrice,
                partialTotalFees,
                prev.tickerSnapshots,
              );
              const posCurr = effectivePos.currency ?? spec.currency;
              creditAccountDelta(posAccountId, partialMetrics.netPnl, partialFee, posCurr);
              newHistory.push({
                id: `trd-ptp-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
                instrumentId: effectivePos.instrumentId,
                symbol: effectivePos.symbol,
                side: effectivePos.side,
                qty: atmEval.partialCloseQty,
                entryPrice: effectivePos.entryPrice,
                exitPrice: closePrice,
                entryTimeMs: effectivePos.entryTimeMs,
                exitTimeMs: now,
                realizedPnl: partialMetrics.netPnl,
                realizedPnlPercent: partialMetrics.pnlPercent,
                reason: 'TAKE_PROFIT',
                multiplier: mult,
                isReplay: effectivePos.isReplay ?? isReplay,
                currency: posCurr,
                exchange: effectivePos.exchange ?? spec.exchangeType,
                feesPaid: partialTotalFees,
                accountId: posAccountId,
              });
              const remainingQty = Number((prevQty - atmEval.partialCloseQty).toFixed(6));
              const remainingFees = Number(Math.max(0, (effectivePos.feesPaid ?? 0) - closedEntryFee).toFixed(4));
              effectivePos = {
                ...effectivePos,
                qty: remainingQty,
                feesPaid: remainingFees,
              };
              positionsChanged = true;
            }
          }

          const openMetrics = computePositionPnLMetrics(
            spec,
            effectivePos.symbol,
            effectivePos.side,
            effectivePos.qty,
            mult,
            effectivePos.entryPrice,
            closePrice,
            effectivePos.feesPaid ?? 0,
            prev.tickerSnapshots,
          );
          if (
            effectivePos.currentPrice !== closePrice ||
            effectivePos.unrealizedPnl !== openMetrics.netPnl ||
            effectivePos.multiplier !== mult
          ) {
            positionsChanged = true;
            affectedAccountIds.add(posAccountId);
          }
          remainingPositions.push({
            ...effectivePos,
            currentPrice: closePrice,
            unrealizedPnl: openMetrics.netPnl,
            unrealizedPnlPercent: openMetrics.pnlPercent,
            multiplier: mult,
            accountId: posAccountId,
          });
        }
      }

      // 3. Evaluate Live Broker Orders & Positions (strictly blocked during Bar Replay)
      let nextLiveOrders = prev.liveOrders;
      if (!isReplay && prev.liveOrders.length > 0 && !isDirectOptionTick) {
        const clonedLive: LiveOrderRecord[] = [];
        for (let i = 0; i < prev.liveOrders.length; i++) {
          const lo = prev.liveOrders[i];
          if (lo.status !== 'OPEN' && lo.status !== 'FILLED') {
            clonedLive.push(lo);
            continue;
          }
          if (
            !doesPaperItemMatchTickTarget(
              targetKey,
              lo.instrumentId,
              lo.symbol,
              undefined,
              prev.selectedInstrumentId,
              prev.selectedSymbol,
            )
          ) {
            clonedLive.push(lo);
            continue;
          }

          const inst = prev.instruments.find((ins) => ins.id === lo.instrumentId || ins.symbol === lo.symbol);
          const brokerSpec = getBrokerSpecification(lo.broker, inst, lo.symbol);
          const mult = lo.multiplier ?? brokerSpec.contractMultiplier ?? 1;
          const effSpec = mult !== brokerSpec.contractMultiplier ? { ...brokerSpec, contractMultiplier: mult } : brokerSpec;

          if (lo.status === 'OPEN') {
            const shouldFillLive =
              (lo.orderType === 'LIMIT' &&
                ((lo.side === 'BUY' && lowPrice <= lo.price) || (lo.side === 'SELL' && highPrice >= lo.price))) ||
              (lo.orderType === 'STOP' &&
                ((lo.side === 'BUY' && highPrice >= lo.price) || (lo.side === 'SELL' && lowPrice <= lo.price)));
            if (shouldFillLive) {
              const entryFee = calculateOrderFees(effSpec, lo.side, lo.price, lo.qty, lo.symbol);
              const m = computePositionPnLMetrics(
                effSpec,
                lo.symbol,
                lo.side,
                lo.qty,
                mult,
                lo.price,
                closePrice,
                entryFee,
                prev.tickerSnapshots,
              );
              liveOrdersChanged = true;
              liveOrdersPersistentChanged = true;
              clonedLive.push({
                ...lo,
                status: 'FILLED',
                multiplier: mult,
                currency: lo.currency || effSpec.currency,
                currentPrice: closePrice,
                feesPaid: Number(entryFee.toFixed(2)),
                unrealizedPnl: Number(m.netPnl.toFixed(2)),
                unrealizedPnlPercent: Number(m.pnlPercent.toFixed(2)),
                filledAtMs: now,
              });
            } else {
              clonedLive.push(lo);
            }
            continue;
          }

          // FILLED live position: check SL / TP and refresh live Unrealized P&L
          let liveClosedExit: number | null = null;
          if (lo.side === 'BUY') {
            if (lo.stopLoss && lowPrice <= lo.stopLoss) liveClosedExit = lo.stopLoss;
            else if (lo.takeProfit && highPrice >= lo.takeProfit) liveClosedExit = lo.takeProfit;
          } else {
            if (lo.stopLoss && highPrice >= lo.stopLoss) liveClosedExit = lo.stopLoss;
            else if (lo.takeProfit && lowPrice <= lo.takeProfit) liveClosedExit = lo.takeProfit;
          }

          if (liveClosedExit !== null) {
            const exitSide: PaperOrderSide = lo.side === 'BUY' ? 'SELL' : 'BUY';
            const entryFee =
              typeof lo.feesPaid === 'number'
                ? lo.feesPaid
                : calculateOrderFees(effSpec, lo.side, lo.price, lo.qty, lo.symbol);
            const exitFee = calculateOrderFees(effSpec, exitSide, liveClosedExit, lo.qty, lo.symbol);
            const totalFees = entryFee + exitFee;
            const m = computePositionPnLMetrics(
              effSpec,
              lo.symbol,
              lo.side,
              lo.qty,
              mult,
              lo.price,
              liveClosedExit,
              totalFees,
              prev.tickerSnapshots,
            );
            liveOrdersChanged = true;
            liveOrdersPersistentChanged = true;
            clonedLive.push({
              ...lo,
              status: 'CLOSED',
              multiplier: mult,
              currency: lo.currency || effSpec.currency,
              currentPrice: liveClosedExit,
              exitPrice: liveClosedExit,
              feesPaid: Number(totalFees.toFixed(2)),
              realizedPnl: Number(m.netPnl.toFixed(2)),
              realizedPnlPercent: Number(m.pnlPercent.toFixed(2)),
              unrealizedPnl: 0,
              unrealizedPnlPercent: 0,
              closedAtMs: now,
            });
          } else {
            const entryFee =
              typeof lo.feesPaid === 'number'
                ? lo.feesPaid
                : calculateOrderFees(effSpec, lo.side, lo.price, lo.qty, lo.symbol);
            const m = computePositionPnLMetrics(
              effSpec,
              lo.symbol,
              lo.side,
              lo.qty,
              mult,
              lo.price,
              closePrice,
              entryFee,
              prev.tickerSnapshots,
            );
            const nextUnreal = Number(m.netPnl.toFixed(2));
            const nextUnrealPct = Number(m.pnlPercent.toFixed(2));
            if (lo.currentPrice !== closePrice || lo.unrealizedPnl !== nextUnreal || lo.multiplier !== mult) {
              liveOrdersChanged = true;
              clonedLive.push({
                ...lo,
                multiplier: mult,
                currency: lo.currency || effSpec.currency,
                currentPrice: closePrice,
                feesPaid: Number(entryFee.toFixed(2)),
                unrealizedPnl: nextUnreal,
                unrealizedPnlPercent: nextUnrealPct,
              });
            } else {
              clonedLive.push(lo);
            }
          }
        }
        if (liveOrdersChanged) {
          nextLiveOrders = clonedLive;
          if (liveOrdersPersistentChanged) {
            tryWriteLocalStorageJson('insiderview_live_orders_v1', nextLiveOrders);
          }
        }
      }

      if (!positionsChanged && !ordersChanged && newHistory.length === 0 && !liveOrdersChanged) {
        return {};
      }

      if (!positionsChanged && !ordersChanged && newHistory.length === 0 && liveOrdersChanged) {
        return { liveOrders: nextLiveOrders };
      }

      const activeScopedPositions = remainingPositions.filter(
        (p) => resolveDesktopPaperAccountId(p) === prev.activePaperAccountId,
      );
      let activeTotalUnrealized = sumPositionsUnrealizedInAccountCurrency(
        activeScopedPositions,
        acctCurr,
        prev.tickerSnapshots,
      );

      // Update Prop-Firm Risk Manager on closed trades + live unrealized drawdown (strictly skipped in Replay)
      let nextRiskState = prev.riskManagerState;
      let riskStateChanged = false;
      if (!isReplay) {
        const todayUtc = getUtcTradingDayKey(now);
        if (nextRiskState.tradingDayUtc !== todayUtc) {
          nextRiskState = createInitialRiskManagerState(now);
          riskStateChanged = true;
        }
        if (newHistory.length > 0) {
          let realizedDelta = 0;
          let fullCloseCount = 0;
          let streak = nextRiskState.consecutiveLosses;
          for (const rec of newHistory) {
            if (rec.isReplay) continue;
            const pnlAcct = convertAmountToAccountCurrency(
              rec.realizedPnl,
              rec.currency ?? acctCurr,
              acctCurr,
              prev.tickerSnapshots,
            );
            realizedDelta += pnlAcct;
            const isPartialTp = rec.id.startsWith('trd-ptp-');
            if (!isPartialTp) {
              fullCloseCount += 1;
              streak = pnlAcct < 0 ? streak + 1 : 0;
            }
          }
          nextRiskState = {
            ...nextRiskState,
            dailyRealizedPnl: Number((nextRiskState.dailyRealizedPnl + realizedDelta).toFixed(2)),
            dailyTradeCount: nextRiskState.dailyTradeCount + fullCloseCount,
            consecutiveLosses: streak,
          };
          riskStateChanged = true;
        }
        if (prev.riskManagerConfig.enabled && !nextRiskState.locked) {
          const currSym = acctCurr === 'INR' ? '₹' : '$';
          const rCheck = evaluateRiskManager(prev.riskManagerConfig, nextRiskState, activeTotalUnrealized, currSym);
          if (rCheck.breached) {
            nextRiskState = {
              ...nextRiskState,
              locked: true,
              breachCode: rCheck.code,
              reason: rCheck.reason,
              lockedAtMs: now,
            };
            riskStateChanged = true;
            const liveRemaining = remainingPositions.filter((fp) => !fp.isReplay);
            if (rCheck.shouldAutoFlatten && liveRemaining.length > 0) {
              // Auto-flatten all live open paper positions & cancel live open orders on daily loss breach
              let flattenedPnlAcct = 0;
              let flattenedCount = 0;
              let flattenedStreak = nextRiskState.consecutiveLosses;
              const flattenedIds = new Set<string>();
              for (const fp of liveRemaining) {
                flattenedIds.add(fp.id);
                const fpAcctId: PaperAccountId = resolveDesktopPaperAccountId({
                  accountId: fp.accountId,
                  instrumentId: fp.instrumentId,
                  symbol: fp.symbol,
                  currency: fp.currency,
                  exchange: fp.exchange,
                });
                const posCurr = fp.currency ?? getPaperAccountCurrency(fpAcctId);
                creditAccountDelta(fpAcctId, fp.unrealizedPnl, 0, posCurr);
                const pnlAcct = convertAmountToAccountCurrency(fp.unrealizedPnl, posCurr, acctCurr, prev.tickerSnapshots);
                flattenedPnlAcct += pnlAcct;
                flattenedCount += 1;
                flattenedStreak = pnlAcct < 0 ? flattenedStreak + 1 : 0;
                newHistory.push({
                  id: `trd-risk-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
                  instrumentId: fp.instrumentId,
                  symbol: fp.symbol,
                  side: fp.side,
                  qty: fp.qty,
                  entryPrice: fp.entryPrice,
                  exitPrice: fp.currentPrice,
                  entryTimeMs: fp.entryTimeMs,
                  exitTimeMs: now,
                  realizedPnl: fp.unrealizedPnl,
                  realizedPnlPercent: fp.unrealizedPnlPercent,
                  reason: 'STOP_LOSS',
                  multiplier: fp.multiplier ?? 1,
                  isReplay: false,
                  currency: posCurr,
                  exchange: fp.exchange,
                  feesPaid: fp.feesPaid ?? 0,
                  accountId: fpAcctId,
                });
                smartDomAtmRuntimeMap.delete(fp.id);
              }
              const keptReplayPositions = remainingPositions.filter((fp) => !flattenedIds.has(fp.id));
              remainingPositions.length = 0;
              remainingPositions.push(...keptReplayPositions);
              for (let oi = 0; oi < updatedOrders.length; oi += 1) {
                if (updatedOrders[oi].status === 'OPEN' && !updatedOrders[oi].isReplay) {
                  ensureMutableOrders()[oi] = { ...updatedOrders[oi], status: 'CANCELLED' };
                  ordersChanged = true;
                }
              }
              positionsChanged = true;
              persistentPaperChanged = true;
              activeTotalUnrealized = sumPositionsUnrealizedInAccountCurrency(
                remainingPositions.filter((p) => resolveDesktopPaperAccountId(p) === prev.activePaperAccountId),
                acctCurr,
                prev.tickerSnapshots,
              );
              nextRiskState = {
                ...nextRiskState,
                dailyRealizedPnl: Number((nextRiskState.dailyRealizedPnl + flattenedPnlAcct).toFixed(2)),
                dailyTradeCount: nextRiskState.dailyTradeCount + flattenedCount,
                consecutiveLosses: flattenedStreak,
              };
            }
          }
        }
        if (riskStateChanged) {
          tryWriteLocalStorageJson('insiderview_risk_mgr_state_v1', nextRiskState);
        }
      }

      const finalPositions = positionsChanged ? remainingPositions : prev.paperPositions;
      const finalOrders = ordersChanged ? capPaperOrders(updatedOrders) : prev.paperOrders;
      const nextHistory =
        newHistory.length > 0
          ? capPaperTradeHistory([...newHistory, ...prev.paperTradeHistory])
          : prev.paperTradeHistory;

      // Rebuild per-wallet balances, fees, and scoped equity cleanly across all affected wallets
      let accountsChanged = false;
      const nextAccountsById: Record<PaperAccountId, PaperAccount> = { ...prev.paperAccountsById };
      if (positionsChanged || ordersChanged || newHistory.length > 0) {
        affectedAccountIds.add(prev.activePaperAccountId);
      }
      for (const accId of affectedAccountIds) {
        const baseAcct =
          accId === prev.activePaperAccountId
            ? prev.paperAccount
            : (prev.paperAccountsById[accId] ?? prev.paperAccount);
        if (!baseAcct) continue;
        const aCurr = baseAcct.currency || getPaperAccountCurrency(accId);
        const balDelta = balanceDeltaByAcct[accId] ?? 0;
        const feeDelta = feeDeltaByAcct[accId] ?? 0;
        const nextBal = baseAcct.balance + balDelta;
        const nextFees = (baseAcct.totalFeesPaid ?? 0) + feeDelta;
        const scopedUnreal = sumPositionsUnrealizedInAccountCurrency(
          finalPositions.filter((p) => resolveDesktopPaperAccountId(p) === accId),
          aCurr,
          prev.tickerSnapshots,
        );
        const nextEq = nextBal + scopedUnreal;
        if (
          nextBal !== baseAcct.balance ||
          nextEq !== baseAcct.equity ||
          nextFees !== (baseAcct.totalFeesPaid ?? 0)
        ) {
          accountsChanged = true;
          nextAccountsById[accId] = {
            ...baseAcct,
            balance: nextBal,
            equity: nextEq,
            totalFeesPaid: nextFees,
          };
        }
      }
      const nextAccount: PaperAccount = accountsChanged
        ? (nextAccountsById[prev.activePaperAccountId] ?? prev.paperAccount)
        : prev.paperAccount;
      const hasPersistentPaperMutation = persistentPaperChanged || newHistory.length > 0 || ordersChanged;
      const updatedStamp = hasPersistentPaperMutation ? Date.now() : undefined;
      if (hasPersistentPaperMutation) {
        persistPaperTrading(
          nextAccount,
          finalPositions,
          finalOrders,
          nextHistory,
          prev.activePaperAccountId,
          accountsChanged ? nextAccountsById : prev.paperAccountsById,
          updatedStamp,
        );
      }

      const newlyClosedLiveOrders = liveOrdersChanged
        ? nextLiveOrders.filter((lo) => {
            if (lo.status !== 'CLOSED') return false;
            const before = prev.liveOrders.find((p) => p.id === lo.id);
            return before && before.status !== 'CLOSED';
          })
        : [];
      const autoLoggedEval = appendAutoLoggedJournalEntries(
        prev.journalEntries,
        prev.journalAutoLog,
        acctCurr,
        newHistory,
        newlyClosedLiveOrders,
      );

      return {
        ...(positionsChanged ? { paperPositions: finalPositions } : {}),
        ...(ordersChanged ? { paperOrders: finalOrders } : {}),
        ...(newHistory.length > 0 ? { paperTradeHistory: nextHistory } : {}),
        ...(accountsChanged ? { paperAccountsById: nextAccountsById, paperAccount: nextAccount } : {}),
        ...(hasPersistentPaperMutation && updatedStamp !== undefined ? { paperAccountsUpdatedAtMs: updatedStamp } : {}),
        ...(riskStateChanged ? { riskManagerState: nextRiskState } : {}),
        ...(liveOrdersChanged ? { liveOrders: nextLiveOrders } : {}),
        ...(autoLoggedEval ? { journalEntries: autoLoggedEval } : {}),
      };
    }),

  syncPaperOptionsFromChain: (chain) =>
    set((prev) => {
      if (prev.isReplayActive || !chain?.strikes?.length) return {};
      const hasOptionOrders = prev.paperOrders.some((o) => o.status === 'OPEN' && !o.isReplay && o.optionDetails);
      const hasOptionPositions = prev.paperPositions.some((p) => !p.isReplay && p.optionDetails);
      if (!hasOptionOrders && !hasOptionPositions) return {};

      const chainUnd = normalizeOptionUnderlyingKey(chain.underlying);
      const chainProviderUpper = (chain.provider || '').toUpperCase();
      const isIndianChain =
        isIndianOptionUnderlying(chain.underlying) ||
        chainProviderUpper === 'NSE' ||
        chainProviderUpper === 'FYERS';
      const chainNow = chain.updatedAtMs || Date.now();
      const chainSession = getMarketSessionStatus({
        symbol: chain.underlying,
        provider: chainProviderUpper || (isIndianChain ? 'FYERS' : 'COINDCX'),
        assetCategory: isIndianChain ? 'INDIAN_FNO' : 'CRYPTO_OPTIONS',
        nowMs: chainNow,
      });
      const isChainSessionOpen =
        String(chain.status || '').toUpperCase() !== 'CLOSED' && (chainSession?.isOpen ?? true);
      const chainExpMs = parseOptionExpiryTimestampMs(chain.selectedExpiry, {
        isIndian: isIndianChain,
        fallbackDteDays: chain.dte,
        referenceNowMs: chainNow,
      });

      const byContractSymbol = new Map<string, OptionContractQuote>();
      const byStrikeSide = new Map<string, OptionContractQuote>();
      for (const row of chain.strikes) {
        if (row.call && row.call.ltp > 0) {
          if (row.call.symbol) byContractSymbol.set(row.call.symbol.toUpperCase(), row.call);
          byStrikeSide.set(`${row.strike}:CALL`, row.call);
        }
        if (row.put && row.put.ltp > 0) {
          if (row.put.symbol) byContractSymbol.set(row.put.symbol.toUpperCase(), row.put);
          byStrikeSide.set(`${row.strike}:PUT`, row.put);
        }
      }

      const isPrimaryChainExpiry =
        !chain.availableExpiries?.length || chain.availableExpiries[0] === chain.selectedExpiry;

      const matchChainQuote = (
        details: OptionPositionMeta,
        fallbackSym: string,
      ): OptionContractQuote | undefined => {
        if (details.contractSymbol) {
          const exact = byContractSymbol.get(details.contractSymbol.toUpperCase());
          if (exact) return exact;
        }
        const optUnd = normalizeOptionUnderlyingKey(details.underlyingSymbol || fallbackSym);
        if (optUnd && chainUnd && optUnd !== chainUnd) return undefined;
        const expiryMatches =
          isSameOptionExpiryWindow(details.expiryMs, chainExpMs) ||
          (!details.contractSymbol && isPrimaryChainExpiry && details.expiryMs > chainNow - 86400000);
        if (!expiryMatches) return undefined;
        return byStrikeSide.get(`${details.strike}:${details.optionType}`);
      };

      let positionsChanged = false;
      let ordersChanged = false;
      const acctCurr = prev.paperAccount.currency || 'USD';
      const balanceDeltaByAcct: Partial<Record<PaperAccountId, number>> = {};
      const feeDeltaByAcct: Partial<Record<PaperAccountId, number>> = {};
      const affectedAccountIds = new Set<PaperAccountId>();
      const creditChainAccountDelta = (
        acctId: PaperAccountId,
        pnlAmount: number,
        feeAmount: number,
        itemCurrency: string,
      ) => {
        const targetAcct =
          acctId === prev.activePaperAccountId
            ? prev.paperAccount
            : (prev.paperAccountsById[acctId] ?? prev.paperAccount);
        const targetCurr = targetAcct.currency || getPaperAccountCurrency(acctId);
        if (pnlAmount !== 0) {
          balanceDeltaByAcct[acctId] =
            (balanceDeltaByAcct[acctId] ?? 0) +
            convertAmountToAccountCurrency(pnlAmount, itemCurrency, targetCurr, prev.tickerSnapshots);
        }
        if (feeAmount !== 0) {
          feeDeltaByAcct[acctId] =
            (feeDeltaByAcct[acctId] ?? 0) +
            convertAmountToAccountCurrency(feeAmount, itemCurrency, targetCurr, prev.tickerSnapshots);
        }
        affectedAccountIds.add(acctId);
      };

      const newHistory: PaperTradeRecord[] = [];
      const remainingPositions: PaperPosition[] = [];
      const updatedOrders = [...prev.paperOrders];

      for (let i = 0; i < updatedOrders.length; i++) {
        const order = updatedOrders[i];
        if (order.status !== 'OPEN' || order.isReplay || !order.optionDetails) continue;
        const quote = matchChainQuote(order.optionDetails, order.symbol);
        if (!quote || quote.ltp <= 0) continue;

        let shouldFill = false;
        if (isChainSessionOpen) {
          if (order.type === 'LIMIT') {
            if (order.side === 'BUY' && quote.ltp <= order.price) shouldFill = true;
            if (order.side === 'SELL' && quote.ltp >= order.price) shouldFill = true;
          } else if (order.type === 'STOP') {
            if (order.side === 'BUY' && quote.ltp >= order.price) shouldFill = true;
            if (order.side === 'SELL' && quote.ltp <= order.price) shouldFill = true;
          } else if (order.type === 'STOP_LIMIT') {
            const trig =
              typeof order.stopPrice === 'number' && Number.isFinite(order.stopPrice) && order.stopPrice > 0
                ? order.stopPrice
                : order.price;
            const triggered =
              Boolean(order.stopTriggered) ||
              (order.side === 'BUY' ? quote.ltp >= trig : quote.ltp <= trig);
            if (triggered) {
              if (order.side === 'BUY' && quote.ltp <= order.price) shouldFill = true;
              if (order.side === 'SELL' && quote.ltp >= order.price) shouldFill = true;
            }
          }
        }

        const normalizedQuoteTheta = normalizeSignedOptionTheta(quote.theta);
        const refreshedDetails: OptionPositionMeta = {
          ...order.optionDetails,
          contractSymbol: quote.symbol || order.optionDetails.contractSymbol,
          expiryMs: chainExpMs,
          iv: quote.iv ?? order.optionDetails.iv,
          delta: quote.delta ?? order.optionDetails.delta,
          gamma: quote.gamma ?? order.optionDetails.gamma,
          theta: normalizedQuoteTheta ?? normalizeSignedOptionTheta(order.optionDetails.theta),
          vega: quote.vega ?? order.optionDetails.vega,
          riskFreeRate: isIndianChain ? 0.07 : (order.optionDetails.riskFreeRate ?? 0.045),
          lastExchangeQuote: quote.ltp,
          lastExchangeQuoteAtMs: chainNow,
          lastExchangeSpot: chain.spotPrice > 0 ? chain.spotPrice : order.optionDetails.lastExchangeSpot,
        };

        if (shouldFill) {
          ordersChanged = true;
          updatedOrders[i] = {
            ...order,
            status: 'FILLED',
            filledAtMs: chainNow,
            fillPrice: order.price,
            optionDetails: refreshedDetails,
          };
          const inst = prev.instruments.find((ins) => ins.id === order.instrumentId || ins.symbol === order.symbol);
          const { spec, multiplier: mult } = resolveEffectivePaperSpec({
            instrument: inst,
            symbol: order.symbol,
            multiplierOverride: order.multiplier,
            exchangeHint: order.exchange,
            brokerProfile: 'AUTO',
            isOption: true,
          });
          const spotForFee = chain.spotPrice > 0 ? chain.spotPrice : refreshedDetails.entrySpotPrice;
          const entryFee = calculateOrderFees(
            spec,
            order.side,
            order.price,
            order.qty,
            order.symbol,
            spotForFee,
            order.type === 'LIMIT' || order.type === 'STOP_LIMIT',
          );
          const fillCurr = order.currency ?? spec.currency;
          const orderAccountId: PaperAccountId = resolveDesktopPaperAccountId({
            accountId: order.accountId,
            instrumentId: order.instrumentId,
            symbol: order.symbol,
            currency: fillCurr,
            exchange: order.exchange,
          });
          creditChainAccountDelta(orderAccountId, 0, entryFee, fillCurr);
          const optPnl =
            order.side === 'BUY'
              ? (quote.ltp - order.price) * order.qty * mult - entryFee
              : (order.price - quote.ltp) * order.qty * mult - entryFee;
          const optPnlPct =
            order.price > 0 ? (optPnl / (order.price * order.qty * mult)) * 100 : 0;

          remainingPositions.push({
            id: `pos-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
            instrumentId: order.instrumentId,
            symbol: order.symbol,
            side: order.side,
            qty: order.qty,
            entryPrice: order.price,
            entryTimeMs: chainNow,
            stopLoss: order.stopLoss ?? null,
            takeProfit: order.takeProfit ?? null,
            currentPrice: quote.ltp,
            unrealizedPnl: optPnl,
            unrealizedPnlPercent: optPnlPct,
            multiplier: mult,
            isReplay: false,
            currency: fillCurr,
            exchange: order.exchange ?? spec.exchangeType,
            feesPaid: entryFee,
            optionDetails: refreshedDetails,
            theta: normalizedQuoteTheta,
            accountId: orderAccountId,
          });
          positionsChanged = true;
        } else if (order.optionDetails.lastExchangeQuote !== quote.ltp || order.optionDetails.contractSymbol !== quote.symbol) {
          ordersChanged = true;
          updatedOrders[i] = {
            ...order,
            optionDetails: refreshedDetails,
          };
        }
      }

      for (const pos of prev.paperPositions) {
        if (!pos.optionDetails || pos.isReplay) {
          remainingPositions.push(pos);
          continue;
        }
        const quote = matchChainQuote(pos.optionDetails, pos.symbol);
        if (!quote || quote.ltp <= 0) {
          remainingPositions.push(pos);
          continue;
        }

        const inst = prev.instruments.find((ins) => ins.id === pos.instrumentId || ins.symbol === pos.symbol);
        if (!isChainSessionOpen) {
          remainingPositions.push(pos);
          continue;
        }
        const { spec, multiplier: mult } = resolveEffectivePaperSpec({
          instrument: inst,
          symbol: pos.symbol,
          multiplierOverride: pos.multiplier,
          exchangeHint: pos.exchange,
          brokerProfile: pos.optionDetails ? 'AUTO' : prev.paperBrokerProfile,
          isOption: Boolean(pos.optionDetails),
        });
        const posAccountId: PaperAccountId = resolveDesktopPaperAccountId({
          accountId: pos.accountId,
          instrumentId: pos.instrumentId,
          symbol: pos.symbol,
          currency: pos.currency ?? spec.currency,
          exchange: pos.exchange,
        });
        const currentOptPrice = quote.ltp;

        const slTp = isChainSessionOpen
          ? evaluateOptionSlTpTrigger(pos.side, pos.stopLoss, pos.takeProfit, currentOptPrice)
          : null;
        if (slTp) {
          const exitSide = pos.side === 'BUY' ? 'SELL' : 'BUY';
          const spotForFee = chain.spotPrice > 0 ? chain.spotPrice : pos.optionDetails.entrySpotPrice;
          const exitFee = calculateOrderFees(spec, exitSide, slTp.exitPrice, pos.qty, pos.symbol, spotForFee);
          const totalFees = (pos.feesPaid ?? 0) + exitFee;
          const settledPnl =
            pos.side === 'BUY'
              ? (slTp.exitPrice - pos.entryPrice) * pos.qty * mult - totalFees
              : (pos.entryPrice - slTp.exitPrice) * pos.qty * mult - totalFees;
          const settledPnlPct =
            pos.entryPrice > 0 ? (settledPnl / (pos.entryPrice * pos.qty * mult)) * 100 : 0;
          positionsChanged = true;
          const posCurr = pos.currency ?? spec.currency;
          creditChainAccountDelta(posAccountId, settledPnl, exitFee, posCurr);
          newHistory.push({
            id: `trd-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
            instrumentId: pos.instrumentId,
            symbol: pos.symbol,
            side: pos.side,
            qty: pos.qty,
            entryPrice: pos.entryPrice,
            exitPrice: slTp.exitPrice,
            entryTimeMs: pos.entryTimeMs,
            exitTimeMs: chainNow,
            realizedPnl: settledPnl,
            realizedPnlPercent: settledPnlPct,
            reason: slTp.reason,
            multiplier: mult,
            isReplay: false,
            stopLossPrice: pos.stopLoss ?? null,
            currency: posCurr,
            exchange: pos.exchange ?? spec.exchangeType,
            feesPaid: totalFees,
            optionDetails: pos.optionDetails,
            accountId: posAccountId,
          });
          continue;
        }

        const optPnl =
          pos.side === 'BUY'
            ? (currentOptPrice - pos.entryPrice) * pos.qty * mult - (pos.feesPaid ?? 0)
            : (pos.entryPrice - currentOptPrice) * pos.qty * mult - (pos.feesPaid ?? 0);
        const optPnlPct =
          pos.entryPrice > 0 ? (optPnl / (pos.entryPrice * pos.qty * mult)) * 100 : 0;
        const nextTheta = normalizeSignedOptionTheta(quote.theta) ?? normalizeSignedOptionTheta(pos.theta);
        const nextDetails: OptionPositionMeta = {
          ...pos.optionDetails,
          contractSymbol: quote.symbol || pos.optionDetails.contractSymbol,
          expiryMs: chainExpMs,
          iv: quote.iv ?? pos.optionDetails.iv,
          delta: quote.delta ?? pos.optionDetails.delta,
          gamma: quote.gamma ?? pos.optionDetails.gamma,
          theta: nextTheta ?? normalizeSignedOptionTheta(pos.optionDetails.theta),
          vega: quote.vega ?? pos.optionDetails.vega,
          riskFreeRate: isIndianChain ? 0.07 : (pos.optionDetails.riskFreeRate ?? 0.045),
          lastExchangeQuote: currentOptPrice,
          lastExchangeQuoteAtMs: chainNow,
          lastExchangeSpot: chain.spotPrice > 0 ? chain.spotPrice : pos.optionDetails.lastExchangeSpot,
        };

        if (
          pos.currentPrice !== currentOptPrice ||
          pos.unrealizedPnl !== optPnl ||
          pos.theta !== nextTheta ||
          pos.optionDetails.contractSymbol !== nextDetails.contractSymbol ||
          pos.optionDetails.expiryMs !== nextDetails.expiryMs
        ) {
          positionsChanged = true;
          affectedAccountIds.add(posAccountId);
        }

        remainingPositions.push({
          ...pos,
          currentPrice: currentOptPrice,
          unrealizedPnl: optPnl,
          unrealizedPnlPercent: optPnlPct,
          multiplier: mult,
          theta: nextTheta,
          optionDetails: nextDetails,
          accountId: posAccountId,
        });
      }

      if (!positionsChanged && !ordersChanged && newHistory.length === 0) {
        return {};
      }

      const nextOrders = ordersChanged ? capPaperOrders(updatedOrders) : prev.paperOrders;
      const nextHistory =
        newHistory.length > 0
          ? capPaperTradeHistory([...newHistory, ...prev.paperTradeHistory])
          : prev.paperTradeHistory;

      const nextAccountsById: Record<PaperAccountId, PaperAccount> = { ...prev.paperAccountsById };
      affectedAccountIds.add(prev.activePaperAccountId);
      for (const accId of affectedAccountIds) {
        const baseAcct =
          accId === prev.activePaperAccountId
            ? prev.paperAccount
            : (prev.paperAccountsById[accId] ?? prev.paperAccount);
        if (!baseAcct) continue;
        const aCurr = baseAcct.currency || getPaperAccountCurrency(accId);
        const nextBal = baseAcct.balance + (balanceDeltaByAcct[accId] ?? 0);
        const nextFees = (baseAcct.totalFeesPaid ?? 0) + (feeDeltaByAcct[accId] ?? 0);
        const scopedUnreal = sumPositionsUnrealizedInAccountCurrency(
          remainingPositions.filter((p) => resolveDesktopPaperAccountId(p) === accId),
          aCurr,
          prev.tickerSnapshots,
        );
        nextAccountsById[accId] = {
          ...baseAcct,
          balance: nextBal,
          equity: nextBal + scopedUnreal,
          totalFeesPaid: nextFees,
        };
      }
      const nextAccount: PaperAccount = nextAccountsById[prev.activePaperAccountId] ?? prev.paperAccount;
      const hasPersistentOptionMutation = newHistory.length > 0 || ordersChanged;
      const optionUpdatedStamp = hasPersistentOptionMutation ? Date.now() : undefined;
      if (hasPersistentOptionMutation) {
        persistPaperTrading(
          nextAccount,
          remainingPositions,
          nextOrders,
          nextHistory,
          prev.activePaperAccountId,
          nextAccountsById,
          optionUpdatedStamp,
        );
      }

      const autoLoggedOpt = appendAutoLoggedJournalEntries(
        prev.journalEntries,
        prev.journalAutoLog,
        acctCurr,
        newHistory,
      );

      return {
        paperPositions: remainingPositions,
        ...(ordersChanged ? { paperOrders: nextOrders } : {}),
        ...(newHistory.length > 0 ? { paperTradeHistory: nextHistory } : {}),
        paperAccountsById: nextAccountsById,
        paperAccount: nextAccount,
        ...(hasPersistentOptionMutation && optionUpdatedStamp !== undefined
          ? { paperAccountsUpdatedAtMs: optionUpdatedStamp }
          : {}),
        ...(autoLoggedOpt ? { journalEntries: autoLoggedOpt } : {}),
      };
    }),

  toggleVisualOrder: () =>
    set((prev) => {
      const nextActive = !prev.isVisualOrderActive;
      return {
        isVisualOrderActive: nextActive,
        draftVisualOrder: nextActive ? prev.draftVisualOrder : null,
      };
    }),

  setDraftVisualOrder: (draftVisualOrder) => set({ draftVisualOrder }),
});
