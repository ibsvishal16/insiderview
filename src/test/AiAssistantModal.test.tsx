import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { AiAssistantModal, resetAiChatSessionCache } from '../components/ai/AiAssistantModal';
import { PythonStudioModal } from '../components/scripts/PythonStudioModal';
import { UserProfileMenu } from '../components/layout/UserProfileMenu';
import { BottomTradingPanel } from '../components/layout/BottomTradingPanel';
import { RightMarketDock } from '../components/layout/RightMarketDock';
import { StatusBar } from '../components/layout/StatusBar';
import { backendClient } from '../services/backend-client';
import { useAppStore } from '../store/useAppStore';

describe('AiAssistantModal — Dual-Mode Gemini AI Assistant', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    resetAiChatSessionCache();
    useAppStore.setState({
      isAiAssistantOpen: false,
      isPythonStudioOpen: false,
      pythonStudioDraft: null,
      drawings: [],
      selectedSymbol: 'SOLUSDT',
      selectedInstrumentId: 'BINANCE:SPOT:SOLUSDT',
      activeTimeframe: '30m',
      activeChartType: 'candlestick',
      candles: [
        {
          symbol: 'SOLUSDT',
          timeframe: '30m',
          openTimeMs: 1700000000000,
          open: 70,
          high: 72,
          low: 69,
          close: 71.5,
          volume: 1250,
          isComplete: true,
          source: 'rest',
          ingestedAt: new Date().toISOString(),
        },
      ],
    });
  });

  it('opens Gemini AI as a right-side split panel from UserProfileMenu & RightMarketDock and removes old Bottom & StatusBar Assistant buttons', async () => {
    vi.spyOn(backendClient, 'fetchAiConfig').mockResolvedValue({
      hasApiKey: false,
      maskedKey: '',
      model: 'gemini-2.5-flash',
      defaultMode: 'normal',
      supportedModels: ['gemini-2.5-flash', 'gemini-2.5-pro'],
    });

    render(
      <>
        <UserProfileMenu />
        <BottomTradingPanel />
        <RightMarketDock />
        <StatusBar />
        <AiAssistantModal dockSide="right" />
      </>,
    );

    // Bottom bar Gemini AI pill and StatusBar Assistant pill are cleanly removed
    expect(screen.queryByTestId('open-ai-assistant-bottom-btn')).not.toBeInTheDocument();
    expect(screen.queryByTestId('statusbar-ai-assistant-btn')).not.toBeInTheDocument();

    // 1. Open from UserProfileMenu
    fireEvent.click(screen.getByTestId('titlebar-user-badge'));
    const menuAiBtn = await screen.findByTestId('menu-ai-assistant-btn');
    fireEvent.click(menuAiBtn);
    expect(useAppStore.getState().isAiAssistantOpen).toBe(true);
    const panel = await screen.findByTestId('ai-assistant-modal');
    expect(panel).toBeInTheDocument();
    expect(panel.getAttribute('data-dock-side')).toBe('right');
    expect(screen.getByTestId('ai-assistant-resizer')).toBeInTheDocument();
    expect(screen.getByTestId('ai-welcome-hero')).toHaveTextContent(
      'Ask anything about SOLUSDT',
    );

    // Close panel
    fireEvent.click(screen.getByTestId('ai-assistant-close-btn'));
    expect(useAppStore.getState().isAiAssistantOpen).toBe(false);

    // 2. Open from RightMarketDock AI rail button & verify Mark Key Levels plots real chart lines
    fireEvent.click(screen.getByTestId('right-dock-tab-ai-assistant'));
    expect(useAppStore.getState().isAiAssistantOpen).toBe(true);
    expect(await screen.findByTestId('ai-assistant-modal')).toBeInTheDocument();

    fireEvent.click(screen.getByTestId('ai-mark-key-levels-btn'));
    expect(useAppStore.getState().drawings).toHaveLength(3);
    expect(useAppStore.getState().drawings.every((d) => d.tool === 'hline')).toBe(true);
    expect(screen.getByTestId('ai-messages-list')).toHaveTextContent('Marked 3 Key Levels on SOLUSDT');
  });

  it('saves Gemini API key & switches between Normal and Gemini API modes', async () => {
    vi.spyOn(backendClient, 'fetchAiConfig').mockResolvedValue({
      hasApiKey: false,
      maskedKey: '',
      model: 'gemini-2.5-flash',
      defaultMode: 'normal',
      supportedModels: ['gemini-2.5-flash', 'gemini-2.5-pro'],
    });
    const saveSpy = vi.spyOn(backendClient, 'saveAiConfig').mockResolvedValue({
      ok: true,
      hasApiKey: true,
      maskedKey: 'AIza...test',
      model: 'gemini-2.5-pro',
      defaultMode: 'api',
    });

    useAppStore.getState().setAiAssistantOpen(true);
    render(<AiAssistantModal />);

    fireEvent.click(screen.getByTestId('ai-mode-api-btn'));
    expect(await screen.findByTestId('ai-settings-drawer')).toBeInTheDocument();

    fireEvent.change(screen.getByTestId('ai-api-key-input'), {
      target: { value: 'AIzaTestSecretKey123456' },
    });
    fireEvent.change(screen.getByTestId('ai-model-select'), {
      target: { value: 'gemini-2.5-pro' },
    });
    fireEvent.click(screen.getByTestId('ai-save-config-btn'));

    await waitFor(() => {
      expect(saveSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          apiKey: 'AIzaTestSecretKey123456',
          clearApiKey: false,
          model: 'gemini-2.5-pro',
        }),
      );
    });
    expect(await screen.findByText('API Key Ready')).toBeInTheDocument();
  });

  it('sends chat prompt, loads generated Python code into PythonStudioModal, and switches back via Ask Gemini AI', async () => {
    vi.spyOn(backendClient, 'fetchAiConfig').mockResolvedValue({
      hasApiKey: false,
      maskedKey: '',
      model: 'gemini-2.5-flash',
      defaultMode: 'normal',
      supportedModels: ['gemini-2.5-flash', 'gemini-2.5-pro'],
    });
    vi.spyOn(backendClient, 'fetchPythonScripts').mockResolvedValue({
      templates: [],
      scripts: [],
    });
    const generatedCode = 'd = delta\nplot("Delta", d, color="#22c55e", plot_type="bar")';
    const chatSpy = vi.spyOn(backendClient, 'sendAiChat').mockResolvedValue({
      ok: true,
      modeUsed: 'normal',
      reply: 'Here is a Delta Bars histogram indicator.',
      suggestedCode: generatedCode,
      suggestedMode: 'indicator',
    });

    useAppStore.getState().setAiAssistantOpen(true);
    render(
      <>
        <AiAssistantModal />
        <PythonStudioModal />
      </>,
    );

    fireEvent.change(screen.getByTestId('ai-chat-input'), {
      target: { value: 'Delta Bars indicator code' },
    });
    fireEvent.click(screen.getByTestId('ai-send-btn'));

    await waitFor(() => {
      expect(chatSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          message: 'Delta Bars indicator code',
          mode: 'normal',
          chartContext: expect.objectContaining({
            symbol: 'SOLUSDT',
            timeframe: '30m',
          }),
        }),
      );
    });

    const loadBtn = await screen.findByTestId('ai-load-python-studio-btn');
    fireEvent.click(loadBtn);

    expect(useAppStore.getState().isAiAssistantOpen).toBe(false);
    expect(useAppStore.getState().isPythonStudioOpen).toBe(true);
    const editor = (await screen.findByTestId('py-code-editor')) as HTMLTextAreaElement;
    expect(editor.value).toBe(generatedCode);

    // Switch back from PythonStudioModal via Ask Gemini AI
    fireEvent.click(screen.getByTestId('py-open-ai-btn'));
    expect(useAppStore.getState().isPythonStudioOpen).toBe(false);
    expect(useAppStore.getState().isAiAssistantOpen).toBe(true);
  });

  it('removes Open Gemini Web and hides Gemini API settings & models completely when switched back to Free mode', async () => {
    vi.spyOn(backendClient, 'fetchAiConfig').mockResolvedValue({
      hasApiKey: false,
      maskedKey: '',
      model: 'gemini-2.5-flash',
      defaultMode: 'normal',
      supportedModels: ['gemini-2.5-flash', 'gemini-2.5-pro'],
    });

    useAppStore.getState().setAiAssistantOpen(true);
    render(<AiAssistantModal />);

    // Open Gemini Web button is removed
    expect(screen.queryByTestId('ai-open-web-btn')).not.toBeInTheDocument();

    // Switching to API shows Gemini API settings drawer & Gemini models
    fireEvent.click(screen.getByTestId('ai-mode-api-btn'));
    expect(await screen.findByTestId('ai-settings-drawer')).toBeInTheDocument();
    expect((screen.getByTestId('ai-composer-model-select') as HTMLSelectElement).value).toBe('gemini-2.5-flash');

    // Switching back to Free immediately hides Gemini API settings drawer & shows Free Tape AI models only
    fireEvent.click(screen.getByTestId('ai-mode-normal-btn'));
    expect(screen.queryByTestId('ai-settings-drawer')).not.toBeInTheDocument();
    expect(screen.queryByTestId('ai-settings-toggle-btn')).not.toBeInTheDocument();
    expect((screen.getByTestId('ai-composer-model-select') as HTMLSelectElement).value).toBe('tape-ai');
  });

  it('answers ETH/RTH, Compare, Color Linking, SMC, MTF, Position Sizer & Telegram Alerts for FREE in Normal Mode', async () => {
    const r1 = await backendClient.sendAiChat({
      message: 'eth rth aur compare kya hai',
      mode: 'normal',
      chartContext: { symbol: 'BTCUSDT', timeframe: '1D' },
    });
    expect(r1.ok).toBe(true);
    expect(r1.modeUsed).toBe('normal');
    expect(r1.reply).toContain('Extended Trading Hours');
    expect(r1.reply).toContain('Compare');

    const r2 = await backendClient.sendAiChat({
      message: 'top right unlinked blue green red color kya hai',
      mode: 'normal',
    });
    expect(r2.reply).toContain('Multi-Window');

    const r3 = await backendClient.sendAiChat({
      message: 'compare benchmark overlay ka kya kaam hai',
      mode: 'normal',
    });
    expect(r3.reply).toContain('Rebased Mode');

    const r4 = await backendClient.sendAiChat({
      message: 'trendline rsi telegram alert kaise lagaye',
      mode: 'normal',
    });
    expect(r4.reply).toContain('Telegram Bot');

    const r5 = await backendClient.sendAiChat({
      message: 'EMA crossover strategy ka python code do',
      mode: 'normal',
    });
    expect(r5.suggestedMode).toBe('backtest');
    expect(r5.suggestedCode).toContain('ta.crossover');

    // Website-style greetings, thanks & typo-tolerant matching ("benchmrk")
    const rHello = await backendClient.sendAiChat({ message: 'hello', mode: 'normal' });
    expect(rHello.reply).toContain('Insiderview Assistant');
    expect(rHello.reply).toContain('How can I help you');
    expect(rHello.followUps && rHello.followUps.length).toBeGreaterThan(2);

    const rTypo = await backendClient.sendAiChat({ message: 'benchmrk overlay kya hai', mode: 'normal' });
    expect(rTypo.reply).toContain('Compare');

    const rThanks = await backendClient.sendAiChat({ message: 'thanks', mode: 'normal' });
    expect(rThanks.reply).toContain("You're welcome");

    // Newly added features in Free Normal Mode
    const rBubbles = await backendClient.sendAiChat({
      message: 'Big Trade Bubbles aur trapped ring kaise kaam karta hai?',
      mode: 'normal',
    });
    expect(rBubbles.reply).toContain('Big Trade Bubbles');
    expect(rBubbles.reply).toContain('Trapped / Absorption Ring');

    const rPvp = await backendClient.sendAiChat({
      message: 'Periodic Volume Profile pvp settings samjhao',
      mode: 'normal',
    });
    expect(rPvp.reply).toContain('Periodic Volume Profile');
    expect(rPvp.reply).toContain('Period Multiplier');

    const rHtf = await backendClient.sendAiChat({
      message: 'HTF candles overlay kaise use karein?',
      mode: 'normal',
    });
    expect(rHtf.reply).toContain('Higher Timeframe');
    expect(rHtf.reply).toContain('Single');

    const rSep = await backendClient.sendAiChat({
      message: 'Period Separators pdh pdl kaise lagaye?',
      mode: 'normal',
    });
    expect(rSep.reply).toContain('Period Separators');
    expect(rSep.reply).toContain('PDH/PDL');

    const rTpl = await backendClient.sendAiChat({
      message: 'Indicator templates kaise save karein?',
      mode: 'normal',
    });
    expect(rTpl.reply).toContain('Templates');
    expect(rTpl.reply).toContain('Cloud Sync');

    const rCal = await backendClient.sendAiChat({
      message: 'Forex Factory economic calendar aur news icons',
      mode: 'normal',
    });
    expect(rCal.reply).toContain('Economic Calendar');
    expect(rCal.reply).toContain('Actual, Forecast');

    const rCot = await backendClient.sendAiChat({
      message: 'COT report institutional bias kaise dekhein?',
      mode: 'normal',
    });
    expect(rCot.reply).toContain('CFTC Commitments of Traders');
    expect(rCot.reply).toContain('USDJPY');

    const rReplay = await backendClient.sendAiChat({
      message: 'Price-Axis + aur sub-bar replay kaise use karein?',
      mode: 'normal',
    });
    expect(rReplay.reply).toContain('Price-Axis `+`');
    expect(rReplay.reply).toContain('Sub-Bar');

    const rMobile = await backendClient.sendAiChat({
      message: 'Mobile save to gallery aur favorite timeframe cloud sync',
      mode: 'normal',
    });
    expect(rMobile.reply).toContain('Save to Gallery');
    expect(rMobile.reply).toContain('Favorite & Custom Timeframes');
  });
});
