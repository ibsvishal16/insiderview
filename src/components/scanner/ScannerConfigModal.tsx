import React, { useEffect, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Plus,
  Save,
  Trash2,
  X,
  Zap,
} from 'lucide-react';
import type {
  ConditionOperator,
  ConditionRule,
  ConditionType,
  ScannerConfig,
  ScannerProductType,
  ScannerProvider,
} from '../../types/scanner';

export interface ScannerConfigModalProps {
  isOpen: boolean;
  onClose: () => void;
  onSave: (config: ScannerConfig) => Promise<{ success: boolean; error?: string }>;
  configToEdit?: ScannerConfig | null;
}

const CONDITION_TYPES_BY_PROVIDER: Record<
  ScannerProvider,
  Record<ScannerProductType, ConditionType[]>
> = {
  BINANCE: {
    SPOT: ['BIG_TRADE', 'LIQUIDITY_WALL', 'PRICE_ABOVE', 'PRICE_BELOW', 'PRICE_RANGE', 'SPREAD_THRESHOLD', 'QUOTE_CHANGE'],
    FUTURES: ['BIG_TRADE', 'LIQUIDITY_WALL', 'PRICE_ABOVE', 'PRICE_BELOW', 'PRICE_RANGE', 'SPREAD_THRESHOLD', 'QUOTE_CHANGE'],
    FOREX: [],
  },
  COINDCX: {
    SPOT: ['BIG_TRADE', 'LIQUIDITY_WALL', 'PRICE_ABOVE', 'PRICE_BELOW', 'PRICE_RANGE', 'SPREAD_THRESHOLD', 'QUOTE_CHANGE'],
    FUTURES: ['BIG_TRADE', 'LIQUIDITY_WALL', 'PRICE_ABOVE', 'PRICE_BELOW', 'PRICE_RANGE', 'SPREAD_THRESHOLD', 'QUOTE_CHANGE'],
    FOREX: [],
  },
  EXNESS: {
    SPOT: [],
    FUTURES: [],
    // EXNESS FOREX IS STRICTLY QUOTE-ONLY: NO BIG_TRADE, NO LIQUIDITY_WALL
    FOREX: ['PRICE_ABOVE', 'PRICE_BELOW', 'PRICE_RANGE', 'SPREAD_THRESHOLD', 'QUOTE_CHANGE'],
  },
};

const OPERATORS_BY_CONDITION: Record<ConditionType, ConditionOperator[]> = {
  BIG_TRADE: ['GREATER_THAN', 'GREATER_THAN_OR_EQUAL'],
  LIQUIDITY_WALL: ['GREATER_THAN', 'GREATER_THAN_OR_EQUAL'],
  PRICE_ABOVE: ['GREATER_THAN', 'GREATER_THAN_OR_EQUAL'],
  PRICE_BELOW: ['LESS_THAN', 'LESS_THAN_OR_EQUAL'],
  PRICE_RANGE: ['BETWEEN', 'OUTSIDE'],
  SPREAD_THRESHOLD: ['GREATER_THAN', 'LESS_THAN'],
  QUOTE_CHANGE: ['PERCENT_CHANGE_GREATER'],
};

export const ScannerConfigModal: React.FC<ScannerConfigModalProps> = ({
  isOpen,
  onClose,
  onSave,
  configToEdit,
}) => {
  const [name, setName] = useState('');
  const [scannerId, setScannerId] = useState('');
  const [description, setDescription] = useState('');
  const [provider, setProvider] = useState<ScannerProvider>('BINANCE');
  const [productType, setProductType] = useState<ScannerProductType>('SPOT');
  const [instrumentsInput, setInstrumentsInput] = useState('');
  const [conditions, setConditions] = useState<ConditionRule[]>([
    {
      type: 'BIG_TRADE',
      operator: 'GREATER_THAN_OR_EQUAL',
      parameters: { minimum_quantity: 5.0, threshold_mode: 'MINIMUM_BASE_QUANTITY', side: 'BOTH' },
    },
  ]);
  const [cooldownMs, setCooldownMs] = useState(5000);
  const [notifyOnTrigger, setNotifyOnTrigger] = useState(true);
  const [maxAlertsPerMin, setMaxAlertsPerMin] = useState(60);

  const [validationError, setValidationError] = useState<string | null>(null);
  const [validationSuccess, setValidationSuccess] = useState<string | null>(null);
  const [isSaving, setIsSaving] = useState(false);

  useEffect(() => {
    if (configToEdit) {
      setName(configToEdit.name);
      setScannerId(configToEdit.scanner_id);
      setDescription(configToEdit.description || '');
      setProvider(configToEdit.provider);
      setProductType(configToEdit.product_type);
      setInstrumentsInput(configToEdit.instruments.join(', '));
      setConditions(configToEdit.conditions.length > 0 ? configToEdit.conditions : []);
      if (configToEdit.evaluation_config) {
        setCooldownMs(configToEdit.evaluation_config.cooldown_ms);
        setNotifyOnTrigger(configToEdit.evaluation_config.notify_on_trigger);
        setMaxAlertsPerMin(configToEdit.evaluation_config.max_alerts_per_minute);
      }
    } else {
      const generatedId = `sc_${Date.now().toString(36)}`;
      setName('');
      setScannerId(generatedId);
      setDescription('');
      setProvider('BINANCE');
      setProductType('SPOT');
      setInstrumentsInput('BTCUSDT');
      setConditions([
        {
          type: 'BIG_TRADE',
          operator: 'GREATER_THAN_OR_EQUAL',
          parameters: { minimum_quantity: 5.0, threshold_mode: 'MINIMUM_BASE_QUANTITY', side: 'BOTH' },
        },
      ]);
      setCooldownMs(5000);
      setNotifyOnTrigger(true);
      setMaxAlertsPerMin(60);
    }
    setValidationError(null);
    setValidationSuccess(null);
  }, [configToEdit, isOpen]);

  // Handle provider / product change constraints
  const handleProviderChange = (newProvider: ScannerProvider) => {
    setProvider(newProvider);
    let newProd = productType;
    if (newProvider === 'EXNESS') {
      newProd = 'FOREX';
      setProductType('FOREX');
    } else if (newProd === 'FOREX') {
      newProd = 'SPOT';
      setProductType('SPOT');
    }

    // Filter out unsupported conditions for the new provider/product combination
    const allowed = CONDITION_TYPES_BY_PROVIDER[newProvider]?.[newProd] || [];
    setConditions((prev) => {
      const filtered = prev.filter((c) => allowed.includes(c.type));
      if (filtered.length === 0 && allowed.length > 0) {
        const fallbackType = allowed[0];
        return [
          {
            type: fallbackType,
            operator: OPERATORS_BY_CONDITION[fallbackType][0],
            parameters:
              fallbackType === 'BIG_TRADE'
                ? { minimum_quantity: 5.0, threshold_mode: 'MINIMUM_BASE_QUANTITY' }
                : fallbackType === 'LIQUIDITY_WALL'
                ? { minimum_volume: 10.0 }
                : { threshold_price: 50000.0 },
          },
        ];
      }
      return filtered;
    });
  };

  const handleProductChange = (newProd: ScannerProductType) => {
    setProductType(newProd);
    const allowed = CONDITION_TYPES_BY_PROVIDER[provider]?.[newProd] || [];
    setConditions((prev) => prev.filter((c) => allowed.includes(c.type)));
  };

  const addCondition = () => {
    if (conditions.length >= 10) {
      setValidationError('Maximum 10 conditions permitted per scanner configuration');
      return;
    }
    const allowed = CONDITION_TYPES_BY_PROVIDER[provider]?.[productType] || [];
    if (allowed.length === 0) return;
    const nextType = allowed[0];
    setConditions([
      ...conditions,
      {
        type: nextType,
        operator: OPERATORS_BY_CONDITION[nextType][0],
        parameters:
          nextType === 'BIG_TRADE'
            ? { minimum_quantity: 5.0, threshold_mode: 'MINIMUM_BASE_QUANTITY' }
            : nextType === 'LIQUIDITY_WALL'
            ? { minimum_volume: 10.0 }
            : { threshold_price: 50000.0 },
      },
    ]);
  };

  const removeCondition = (idx: number) => {
    if (conditions.length <= 1) {
      setValidationError('At least one condition is required');
      return;
    }
    setConditions(conditions.filter((_, i) => i !== idx));
  };

  const updateConditionType = (idx: number, type: ConditionType) => {
    const next = [...conditions];
    next[idx] = {
      type,
      operator: OPERATORS_BY_CONDITION[type][0],
      parameters:
        type === 'BIG_TRADE'
          ? { minimum_quantity: 5.0, threshold_mode: 'MINIMUM_BASE_QUANTITY', side: 'BOTH' }
          : type === 'LIQUIDITY_WALL'
          ? { minimum_volume: 10.0, relative_ratio: 3.0, persistence_sec: 3.0 }
          : type === 'PRICE_RANGE'
          ? { min_price: 45000.0, max_price: 55000.0 }
          : { threshold_price: 50000.0 },
    };
    setConditions(next);
  };

  const buildConfigPayload = (): ScannerConfig | null => {
    setValidationError(null);
    setValidationSuccess(null);

    const cleanName = name.trim();
    if (!cleanName) {
      setValidationError('Scanner name is required');
      return null;
    }

    const cleanId = scannerId.trim() || `sc_${Date.now().toString(36)}`;

    // Parse instruments
    const instList = instrumentsInput
      .split(',')
      .map((s) => s.trim().toUpperCase())
      .filter(Boolean);

    if (instList.length === 0) {
      setValidationError('At least one instrument symbol is required');
      return null;
    }

    if (instList.length > 50) {
      setValidationError('Maximum 50 instruments permitted per scanner configuration');
      return null;
    }

    // Exness Forex strictly quote-only validation
    if (provider === 'EXNESS' && productType === 'FOREX') {
      for (const cond of conditions) {
        if (cond.type === 'BIG_TRADE' || cond.type === 'LIQUIDITY_WALL') {
          setValidationError(
            'Exness Forex is strictly QUOTE-ONLY (volumeAvailable=False, volume=None). Trade and liquidity wall conditions are forbidden.'
          );
          return null;
        }
      }
    }

    if (conditions.length === 0) {
      setValidationError('At least one condition rule is required');
      return null;
    }

    const payload: ScannerConfig = {
      schema_version: configToEdit?.schema_version || 1,
      scanner_id: cleanId,
      name: cleanName,
      description: description.trim(),
      provider,
      product_type: productType,
      instruments: instList,
      conditions,
      evaluation_config: {
        cooldown_ms: Math.max(0, cooldownMs),
        notify_on_trigger: notifyOnTrigger,
        max_alerts_per_minute: Math.max(1, Math.min(600, maxAlertsPerMin)),
      },
      enabled: configToEdit ? configToEdit.enabled : true,
      auto_start: false,
    };

    return payload;
  };

  const handleValidateClick = () => {
    const payload = buildConfigPayload();
    if (payload) {
      setValidationSuccess('Configuration schema and capability contract validated successfully!');
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const payload = buildConfigPayload();
    if (!payload) return;

    setIsSaving(true);
    try {
      const res = await onSave(payload);
      if (res.success) {
        onClose();
      } else {
        setValidationError(res.error || 'Failed to save scanner configuration');
      }
    } finally {
      setIsSaving(false);
    }
  };

  if (!isOpen) return null;

  const isExnessForex = provider === 'EXNESS' && productType === 'FOREX';
  const allowedConditionTypes = CONDITION_TYPES_BY_PROVIDER[provider]?.[productType] || [];

  return (
    <div
      className="scanner-config-modal-backdrop"
      data-testid="scanner-config-modal"
      onClick={onClose}
      style={{
        position: 'fixed',
        inset: 0,
        background: 'rgba(0, 0, 0, 0.75)',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        zIndex: 9999,
        padding: '16px',
        boxSizing: 'border-box',
      }}
    >
      <div
        className="scanner-config-modal-dialog"
        data-testid="scanner-config-dialog"
        onClick={(e) => e.stopPropagation()}
        style={{
          width: '680px',
          maxWidth: '100%',
          maxHeight: '90vh',
          background: '#161B22',
          border: '1px solid #283040',
          borderRadius: '8px',
          boxShadow: '0 8px 32px rgba(0, 0, 0, 0.5)',
          display: 'flex',
          flexDirection: 'column',
          overflow: 'hidden',
          color: '#E1E3E6',
        }}
      >
        {/* Modal Header */}
        <div
          style={{
            padding: '14px 18px',
            borderBottom: '1px solid #283040',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            background: '#0D1117',
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
            <Zap size={18} color="#2962FF" />
            <h2 style={{ margin: 0, fontSize: '15px', fontWeight: 600, color: '#FFFFFF' }}>
              {configToEdit ? `Edit Scanner: ${configToEdit.name}` : 'New Declarative Scanner Script'}
            </h2>
          </div>
          <button
            type="button"
            data-testid="close-scanner-modal-btn"
            onClick={onClose}
            style={{
              background: 'transparent',
              border: 'none',
              color: '#848E9C',
              cursor: 'pointer',
              padding: '4px',
            }}
          >
            <X size={16} />
          </button>
        </div>

        {/* Modal Body */}
        <form onSubmit={handleSubmit} style={{ overflowY: 'auto', padding: '16px', display: 'flex', flexDirection: 'column', gap: '14px' }}>
          {/* Provider Capability Warning Banner */}
          {isExnessForex ? (
            <div
              data-testid="exness-quote-warning"
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: '8px',
                padding: '8px 12px',
                background: 'rgba(243, 156, 18, 0.12)',
                border: '1px solid #F39C12',
                borderRadius: '4px',
                color: '#F39C12',
                fontSize: '11px',
              }}
            >
              <AlertTriangle size={16} style={{ flexShrink: 0 }} />
              <div>
                <strong>Exness Forex Strict Quote-Only Contract:</strong> Trade volume and orderbook depth wall scanners are disabled by platform policy. Only quote spread and price alerts are supported.
              </div>
            </div>
          ) : provider === 'COINDCX' ? (
            <div style={{ fontSize: '11px', color: '#848E9C', background: '#0D1117', padding: '6px 10px', borderRadius: '4px' }}>
              ℹ️ CoinDCX Depth Capability: Spot up to 200 levels, Futures up to 50 levels.
            </div>
          ) : (
            <div style={{ fontSize: '11px', color: '#848E9C', background: '#0D1117', padding: '6px 10px', borderRadius: '4px' }}>
              ℹ️ Binance Depth Capability: Up to 500 levels supported.
            </div>
          )}

          {/* Validation Feedback Banners */}
          {validationError && (
            <div
              data-testid="validation-error-banner"
              style={{
                padding: '8px 12px',
                background: 'rgba(231, 76, 60, 0.15)',
                border: '1px solid #E74C3C',
                borderRadius: '4px',
                color: '#FF4D4D',
                fontSize: '11px',
              }}
            >
              ⚠️ {validationError}
            </div>
          )}

          {validationSuccess && (
            <div
              data-testid="validation-success-banner"
              style={{
                padding: '8px 12px',
                background: 'rgba(0, 192, 118, 0.15)',
                border: '1px solid #00C076',
                borderRadius: '4px',
                color: '#00C076',
                fontSize: '11px',
              }}
            >
              ✓ {validationSuccess}
            </div>
          )}

          {/* Basic Info Row */}
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '12px' }}>
            <div>
              <label style={{ display: 'block', fontSize: '11px', color: '#848E9C', marginBottom: '4px' }}>
                Scanner Name *
              </label>
              <input
                type="text"
                data-testid="scanner-name-input"
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="e.g. BTC Mega Whale Buy Tracker"
                style={{
                  width: '100%',
                  padding: '7px 10px',
                  background: '#0D1117',
                  border: '1px solid #283040',
                  borderRadius: '4px',
                  color: '#FFFFFF',
                  fontSize: '12px',
                  boxSizing: 'border-box',
                }}
              />
            </div>

            <div>
              <label style={{ display: 'block', fontSize: '11px', color: '#848E9C', marginBottom: '4px' }}>
                Configuration ID
              </label>
              <input
                type="text"
                data-testid="scanner-id-input"
                value={scannerId}
                onChange={(e) => setScannerId(e.target.value)}
                disabled={Boolean(configToEdit)}
                style={{
                  width: '100%',
                  padding: '7px 10px',
                  background: configToEdit ? '#1E232F' : '#0D1117',
                  border: '1px solid #283040',
                  borderRadius: '4px',
                  color: configToEdit ? '#848E9C' : '#FFFFFF',
                  fontSize: '12px',
                  boxSizing: 'border-box',
                }}
              />
            </div>
          </div>

          {/* Provider & Product Scope Row */}
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '12px' }}>
            <div>
              <label style={{ display: 'block', fontSize: '11px', color: '#848E9C', marginBottom: '4px' }}>
                Data Provider *
              </label>
              <select
                data-testid="scanner-provider-select"
                value={provider}
                onChange={(e) => handleProviderChange(e.target.value as ScannerProvider)}
                disabled={Boolean(configToEdit)}
                style={{
                  width: '100%',
                  padding: '7px 10px',
                  background: '#0D1117',
                  border: '1px solid #283040',
                  borderRadius: '4px',
                  color: '#FFFFFF',
                  fontSize: '12px',
                  boxSizing: 'border-box',
                }}
              >
                <option value="BINANCE">Binance</option>
                <option value="COINDCX">CoinDCX</option>
                <option value="EXNESS">Exness</option>
              </select>
            </div>

            <div>
              <label style={{ display: 'block', fontSize: '11px', color: '#848E9C', marginBottom: '4px' }}>
                Product Type *
              </label>
              <select
                data-testid="scanner-product-select"
                value={productType}
                onChange={(e) => handleProductChange(e.target.value as ScannerProductType)}
                disabled={Boolean(configToEdit) || provider === 'EXNESS'}
                style={{
                  width: '100%',
                  padding: '7px 10px',
                  background: provider === 'EXNESS' ? '#1E232F' : '#0D1117',
                  border: '1px solid #283040',
                  borderRadius: '4px',
                  color: '#FFFFFF',
                  fontSize: '12px',
                  boxSizing: 'border-box',
                }}
              >
                {provider === 'EXNESS' ? (
                  <option value="FOREX">FOREX (Quote-Only)</option>
                ) : (
                  <>
                    <option value="SPOT">SPOT</option>
                    <option value="FUTURES">FUTURES</option>
                  </>
                )}
              </select>
            </div>
          </div>

          {/* Monitored Instruments */}
          <div>
            <label style={{ display: 'block', fontSize: '11px', color: '#848E9C', marginBottom: '4px' }}>
              Monitored Instruments (comma-separated, max 50) *
            </label>
            <input
              type="text"
              data-testid="scanner-instruments-input"
              value={instrumentsInput}
              onChange={(e) => setInstrumentsInput(e.target.value)}
              placeholder="e.g. BTCUSDT, ETHUSDT, SOLUSDT"
              style={{
                width: '100%',
                padding: '7px 10px',
                background: '#0D1117',
                border: '1px solid #283040',
                borderRadius: '4px',
                color: '#FFFFFF',
                fontSize: '12px',
                boxSizing: 'border-box',
              }}
            />
          </div>

          {/* Condition Rules Section */}
          <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
              <label style={{ fontSize: '12px', fontWeight: 600, color: '#E1E3E6' }}>
                Condition Rules ({conditions.length}/10)
              </label>
              <button
                type="button"
                data-testid="add-condition-rule-btn"
                onClick={addCondition}
                disabled={conditions.length >= 10 || allowedConditionTypes.length === 0}
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: '4px',
                  background: '#1F2430',
                  color: '#2962FF',
                  border: '1px solid #283040',
                  borderRadius: '3px',
                  padding: '3px 8px',
                  fontSize: '10px',
                  fontWeight: 600,
                  cursor: 'pointer',
                }}
              >
                <Plus size={12} />
                <span>Add Condition</span>
              </button>
            </div>

            {conditions.map((rule, idx) => (
              <div
                key={idx}
                data-testid={`condition-rule-row-${idx}`}
                style={{
                  background: '#0D1117',
                  border: '1px solid #283040',
                  borderRadius: '6px',
                  padding: '10px',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: '8px',
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                  {/* Condition Type Selector */}
                  <select
                    value={rule.type}
                    onChange={(e) => updateConditionType(idx, e.target.value as ConditionType)}
                    style={{
                      flex: 1,
                      padding: '5px 8px',
                      background: '#161B22',
                      border: '1px solid #283040',
                      borderRadius: '4px',
                      color: '#E1E3E6',
                      fontSize: '11px',
                    }}
                  >
                    {allowedConditionTypes.map((t) => (
                      <option key={t} value={t}>
                        {t}
                      </option>
                    ))}
                  </select>

                  {/* Operator Selector */}
                  <select
                    value={rule.operator}
                    onChange={(e) => {
                      const next = [...conditions];
                      next[idx].operator = e.target.value as ConditionOperator;
                      setConditions(next);
                    }}
                    style={{
                      width: '180px',
                      padding: '5px 8px',
                      background: '#161B22',
                      border: '1px solid #283040',
                      borderRadius: '4px',
                      color: '#E1E3E6',
                      fontSize: '11px',
                    }}
                  >
                    {OPERATORS_BY_CONDITION[rule.type]?.map((op) => (
                      <option key={op} value={op}>
                        {op}
                      </option>
                    ))}
                  </select>

                  {/* Delete Button */}
                  {conditions.length > 1 && (
                    <button
                      type="button"
                      onClick={() => removeCondition(idx)}
                      style={{
                        background: 'transparent',
                        border: 'none',
                        color: '#E74C3C',
                        cursor: 'pointer',
                        padding: '4px',
                      }}
                    >
                      <Trash2 size={13} />
                    </button>
                  )}
                </div>

                {/* Specific Parameters based on Condition Type */}
                {rule.type === 'BIG_TRADE' && (
                  <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', gap: '8px', fontSize: '11px' }}>
                    <div>
                      <span style={{ color: '#848E9C' }}>Threshold Mode:</span>
                      <select
                        value={String(rule.parameters.threshold_mode || 'MINIMUM_BASE_QUANTITY')}
                        onChange={(e) => {
                          const next = [...conditions];
                          next[idx].parameters.threshold_mode = e.target.value;
                          setConditions(next);
                        }}
                        style={{ width: '100%', padding: '4px', background: '#161B22', border: '1px solid #283040', color: '#FFF', borderRadius: '3px' }}
                      >
                        <option value="MINIMUM_BASE_QUANTITY">Base Quantity</option>
                        <option value="MINIMUM_QUOTE_NOTIONAL">Quote Notional ($)</option>
                      </select>
                    </div>

                    <div>
                      <span style={{ color: '#848E9C' }}>Value Threshold:</span>
                      <input
                        type="number"
                        step="any"
                        value={Number(rule.parameters.minimum_quantity ?? rule.parameters.minimum_notional ?? 5.0)}
                        onChange={(e) => {
                          const next = [...conditions];
                          const v = parseFloat(e.target.value) || 0;
                          if (rule.parameters.threshold_mode === 'MINIMUM_QUOTE_NOTIONAL') {
                            next[idx].parameters.minimum_notional = v;
                          } else {
                            next[idx].parameters.minimum_quantity = v;
                          }
                          setConditions(next);
                        }}
                        style={{ width: '100%', padding: '4px', background: '#161B22', border: '1px solid #283040', color: '#FFF', borderRadius: '3px' }}
                      />
                    </div>

                    <div>
                      <span style={{ color: '#848E9C' }}>Aggressor Side:</span>
                      <select
                        value={String(rule.parameters.side || 'BOTH')}
                        onChange={(e) => {
                          const next = [...conditions];
                          next[idx].parameters.side = e.target.value;
                          setConditions(next);
                        }}
                        style={{ width: '100%', padding: '4px', background: '#161B22', border: '1px solid #283040', color: '#FFF', borderRadius: '3px' }}
                      >
                        <option value="BOTH">BOTH (Buy & Sell)</option>
                        <option value="BUY">BUY Only</option>
                        <option value="SELL">SELL Only</option>
                      </select>
                    </div>
                  </div>
                )}

                {rule.type === 'LIQUIDITY_WALL' && (
                  <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', gap: '8px', fontSize: '11px' }}>
                    <div>
                      <span style={{ color: '#848E9C' }}>Min Volume:</span>
                      <input
                        type="number"
                        step="any"
                        value={Number(rule.parameters.minimum_volume || 10.0)}
                        onChange={(e) => {
                          const next = [...conditions];
                          next[idx].parameters.minimum_volume = parseFloat(e.target.value) || 0;
                          setConditions(next);
                        }}
                        style={{ width: '100%', padding: '4px', background: '#161B22', border: '1px solid #283040', color: '#FFF', borderRadius: '3px' }}
                      />
                    </div>

                    <div>
                      <span style={{ color: '#848E9C' }}>Min Ratio vs Base:</span>
                      <input
                        type="number"
                        step="any"
                        value={Number(rule.parameters.relative_ratio || 3.0)}
                        onChange={(e) => {
                          const next = [...conditions];
                          next[idx].parameters.relative_ratio = parseFloat(e.target.value) || 0;
                          setConditions(next);
                        }}
                        style={{ width: '100%', padding: '4px', background: '#161B22', border: '1px solid #283040', color: '#FFF', borderRadius: '3px' }}
                      />
                    </div>

                    <div>
                      <span style={{ color: '#848E9C' }}>Min Persistence (s):</span>
                      <input
                        type="number"
                        step="any"
                        value={Number(rule.parameters.persistence_sec || 3.0)}
                        onChange={(e) => {
                          const next = [...conditions];
                          next[idx].parameters.persistence_sec = parseFloat(e.target.value) || 0;
                          setConditions(next);
                        }}
                        style={{ width: '100%', padding: '4px', background: '#161B22', border: '1px solid #283040', color: '#FFF', borderRadius: '3px' }}
                      />
                    </div>
                  </div>
                )}

                {(rule.type === 'PRICE_ABOVE' || rule.type === 'PRICE_BELOW') && (
                  <div style={{ fontSize: '11px' }}>
                    <span style={{ color: '#848E9C' }}>Threshold Price ($):</span>
                    <input
                      type="number"
                      step="any"
                      value={Number(rule.parameters.threshold_price || 50000.0)}
                      onChange={(e) => {
                        const next = [...conditions];
                        next[idx].parameters.threshold_price = parseFloat(e.target.value) || 0;
                        setConditions(next);
                      }}
                      style={{ width: '100%', padding: '4px', background: '#161B22', border: '1px solid #283040', color: '#FFF', borderRadius: '3px' }}
                    />
                  </div>
                )}

                {rule.type === 'PRICE_RANGE' && (
                  <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '8px', fontSize: '11px' }}>
                    <div>
                      <span style={{ color: '#848E9C' }}>Min Price:</span>
                      <input
                        type="number"
                        step="any"
                        value={Number(rule.parameters.min_price || 45000.0)}
                        onChange={(e) => {
                          const next = [...conditions];
                          next[idx].parameters.min_price = parseFloat(e.target.value) || 0;
                          setConditions(next);
                        }}
                        style={{ width: '100%', padding: '4px', background: '#161B22', border: '1px solid #283040', color: '#FFF', borderRadius: '3px' }}
                      />
                    </div>
                    <div>
                      <span style={{ color: '#848E9C' }}>Max Price:</span>
                      <input
                        type="number"
                        step="any"
                        value={Number(rule.parameters.max_price || 55000.0)}
                        onChange={(e) => {
                          const next = [...conditions];
                          next[idx].parameters.max_price = parseFloat(e.target.value) || 0;
                          setConditions(next);
                        }}
                        style={{ width: '100%', padding: '4px', background: '#161B22', border: '1px solid #283040', color: '#FFF', borderRadius: '3px' }}
                      />
                    </div>
                  </div>
                )}
              </div>
            ))}
          </div>

          {/* Cooldown & Rate Limiting Settings */}
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', gap: '12px', background: '#0D1117', padding: '10px', borderRadius: '6px' }}>
            <div>
              <label style={{ display: 'block', fontSize: '10px', color: '#848E9C', marginBottom: '2px' }}>
                Cooldown (ms)
              </label>
              <input
                type="number"
                value={cooldownMs}
                onChange={(e) => setCooldownMs(parseInt(e.target.value) || 0)}
                style={{ width: '100%', padding: '4px', background: '#161B22', border: '1px solid #283040', color: '#FFF', borderRadius: '3px', fontSize: '11px' }}
              />
            </div>

            <div>
              <label style={{ display: 'block', fontSize: '10px', color: '#848E9C', marginBottom: '2px' }}>
                Max Alerts / Min
              </label>
              <input
                type="number"
                value={maxAlertsPerMin}
                onChange={(e) => setMaxAlertsPerMin(parseInt(e.target.value) || 60)}
                style={{ width: '100%', padding: '4px', background: '#161B22', border: '1px solid #283040', color: '#FFF', borderRadius: '3px', fontSize: '11px' }}
              />
            </div>

            <div style={{ display: 'flex', flexDirection: 'column', justifyContent: 'center' }}>
              <label style={{ fontSize: '10px', color: '#848E9C', marginBottom: '4px' }}>
                Notify on Trigger
              </label>
              <input
                type="checkbox"
                checked={notifyOnTrigger}
                onChange={(e) => setNotifyOnTrigger(e.target.checked)}
                style={{ width: '16px', height: '16px', cursor: 'pointer' }}
              />
            </div>
          </div>

          {/* Modal Actions Footer */}
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              paddingTop: '10px',
              borderTop: '1px solid #283040',
            }}
          >
            <button
              type="button"
              data-testid="validate-scanner-config-btn"
              onClick={handleValidateClick}
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: '4px',
                background: '#1F2430',
                border: '1px solid #283040',
                color: '#2962FF',
                borderRadius: '4px',
                padding: '6px 12px',
                fontSize: '11px',
                fontWeight: 600,
                cursor: 'pointer',
              }}
            >
              <CheckCircle2 size={13} />
              <span>Validate</span>
            </button>

            <div style={{ display: 'flex', gap: '8px' }}>
              <button
                type="button"
                onClick={onClose}
                style={{
                  background: 'transparent',
                  border: '1px solid #283040',
                  color: '#848E9C',
                  borderRadius: '4px',
                  padding: '6px 14px',
                  fontSize: '11px',
                  cursor: 'pointer',
                }}
              >
                Cancel
              </button>

              <button
                type="submit"
                data-testid="save-scanner-config-btn"
                disabled={isSaving}
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: '4px',
                  background: '#2962FF',
                  border: 'none',
                  color: '#FFFFFF',
                  borderRadius: '4px',
                  padding: '6px 16px',
                  fontSize: '11px',
                  fontWeight: 600,
                  cursor: 'pointer',
                }}
              >
                <Save size={13} />
                <span>{isSaving ? 'Saving…' : configToEdit ? 'Update Scanner' : 'Save Scanner'}</span>
              </button>
            </div>
          </div>
        </form>
      </div>
    </div>
  );
};
