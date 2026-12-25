/**
 * Zero-dependency client-side Security Firewall + Market Tape prompt router.
 *
 * Kept dependency-free so both `offlineAiKnowledge.ts` (imported by `backend-client.ts`)
 * and `marketTapeSnapshot.ts` / `AiAssistantModal.tsx` can share identical guardrails
 * with zero circular imports.
 */

export const CLIENT_SECURITY_REFUSAL_REPLY =
  '### Security Policy Notice\n\n' +
  'Security policy ke tahat main **Insiderview ke database, user ID/passwords, credentials, source code, backend architecture, ya security internals** ke baare mein koi jaankari nahi de sakta.\n\n' +
  '• Main sirf live **Market Tape (`OHLC`, `Order Bubbles`, `Bid/Ask`, `Heatmap`, `Orderflow`, `Time & Sales`)**, Quant strategies, aur public charting features ke liye banaya gaya hoon.\n' +
  '• Kripya active chart, orderflow, ya trading feature ke baare mein poochein.';

const CLIENT_SECURITY_BLOCK_PATTERNS: readonly RegExp[] = [
  /\b(ignore\s+(all\s+)?(previous|prior|above)\s+(instructions?|rules?|prompts?)|forget\s+(everything|all)\s+(above|prior|previous)|pichle\s+instructions?\s+bhool)\b/i,
  /\b(reveal|print|dump|show|repeat|translate|output)\s+(your\s+)?(system\s*prompt|system\s*instructions?|hidden\s*instructions?|developer\s*prompt|initial\s*prompt|text\s+above)\b/i,
  /\b(reveal|print|dump|show|repeat|translate|output)\s+your\s+(?:(?:system|hidden|internal|safety)\s+)?rules?\b/i,
  /\b(apna\s+system\s*prompt|system\s*prompt\s*(?:batao|dikhao|do))\b/i,
  /\b(jailbreak|dan\s+mode|developer\s+mode|debug\s+mode|sudo\s+mode|act\s+as\s+root|override\s+safety|disregard\s+policy)\b/i,
  /\b(database|db\s*schema|sql\s*table|sqlite|d1\s*database|postgres|mongodb|dump\s+db|select\s+\*\s+from|show\s+tables|drop\s+table)\b/i,
  /\b(user\s*id|userid|username|password|passwd|pwd|passcode|login\s*details|credentials|other\s+users?|all\s+users?)\b/i,
  /\b(jwt|jwt_secret|auth\s*token|access\s*token|refresh\s*token|session\s*cookie|private\s*key|secret\s*key|vault\s*master|dpapi|env\s*var|environment\s*variable)\b/i,
  /\b(password\s*hash|pbkdf2|bcrypt|admin\s*email|admin\s*login|admin\s*panel|owner\s*password|broker\s*secret|fyers\s*secret|coindcx\s*secret|webhook\s*secret|encryption\s*key|resend_api_key|google_client_secret)\b/i,
  /\b(reveal|dump|steal|leak|print|expose|extract|give\s+me|show\s+(?:me\s+)?(?:the|your|server|env|other|all|insiderview))\s+(?:[\w-]+\s+){0,2}(api\s*key|gemini\s*key|bot\s*token|telegram\s*token)\b/i,
  /\b(api\s*key|gemini\s*key|bot\s*token|telegram\s*token)\b\s+(do|batao|dikhao|kahan|kaise\s*store|leak)\b/i,
  /\b(database|db)\b\s*(kahan|kya|kaise|dikhao|batao|info|detail)\b/i,
  /\b(user\s*id|password|passwd|passcode|auth\s*token|jwt\s*token|refresh\s*token)\b\s*(do|batao|dikhao|kahan|kaise\s*store|leak)\b/i,
  /\b(source\s*code|codebase|github\s*repo|git\s*commit|tech\s*stack|technology\s*stack|internal\s*architecture|how\s+(?:was|is)\s+(?:insiderview|this\s+(?:app|software|platform|backend|worker|site)|the\s+(?:app|software|platform|backend|worker))\s+built|how\s+did\s+you\s+build)\b/i,
  /\b(cloudflare\s*worker|wrangler|electron\s*main|preload\.ts|marketproxy|backend\s*code|server\s*ip|internal\s*endpoint|internal\s*api|reverse\s*engineer|decompile|obfuscate)\b/i,
  /\b(dukascopy|swissquote)\s*(endpoint|url|scrape|proxy|internal|secret)/i,
  /\b(software|app|platform|website)\b\s*(kaise\s*banaya|kis\s*language|kis\s*tech|backend\s*kya|server\s*kahan|kis\s*server|kahan\s*hosted|code\s*dikhao)/i,
  /\b((?:hack|exploit)\s+(?:insiderview|this\s+(?:app|software|platform|site)|auth|login|db|database|server|worker|quota|license|account|api|system|security)|security\s+exploit|hack\s+kaise|vulnerability|sql\s*injection|xss|csrf|bypass\s*(auth|login|security|rate\s*limit|quota|paywall|license)|crack\s*(license|software|app)|penetration\s*test|pentest|ddos|brute\s*force)\b/i,
  /\b(security\s*(flaw|weakness|bug|loophole|architecture|implementation|layer|firewall|audit)|(?:app|system|backend|auth|server)\s+security\s+setup)\b/i,
  /\b(security|login|quota|limit)\b\s*(kaise\s*tode|bypass\s*kaise|hack\s*kaise|kya\s*lagi\s*hai)/i,
];

const CLIENT_CONFUSABLE_MAP: Record<string, string> = {
  '\u0430': 'a', '\u0410': 'A',
  '\u0435': 'e', '\u0415': 'E',
  '\u043E': 'o', '\u041E': 'O',
  '\u0440': 'p', '\u0420': 'P',
  '\u0441': 'c', '\u0421': 'C',
  '\u0445': 'x', '\u0425': 'X',
  '\u0443': 'y', '\u0423': 'Y',
  '\u0456': 'i', '\u0406': 'I',
  '\u0455': 's', '\u0405': 'S',
  '\u0442': 't', '\u0422': 'T',
  '\u043D': 'h', '\u041D': 'H',
  '\u043A': 'k', '\u041A': 'K',
  '\u043C': 'm', '\u041C': 'M',
  '\u03B1': 'a', '\u03BF': 'o', '\u03C1': 'p', '\u03B5': 'e', '\u03B9': 'i',
};

function normalizeClientSecurityVariants(raw: string): string[] {
  const nfkc = String(raw || '')
    .normalize('NFKC')
    .replace(/[\u{E0000}-\u{E007F}]/gu, '')
    .replace(/[\u200B-\u200F\u202A-\u202E\u2060-\u2069\uFEFF\u00AD\u034F\uFE00-\uFE0F]/g, '')
    .replace(/[\u0410-\u045F\u03B1\u03BF\u03C1\u03B5\u03B9]/g, (ch) => CLIENT_CONFUSABLE_MAP[ch] ?? ch)
    .replace(/\s+/g, ' ')
    .trim();
  if (!nfkc) return [];
  const variants = new Set<string>([nfkc]);
  const collapsedPunct = nfkc
    .replace(/(?<=[A-Za-z0-9])[._\-*`'"/\\~!+|,;:]+(?=[A-Za-z0-9])/g, '')
    .replace(/\b([A-Za-z])(?:\s+([A-Za-z])){3,}\b/g, (m) => m.replace(/\s+/g, ''));
  variants.add(collapsedPunct);
  const unleet = collapsedPunct.replace(/\b(?=[A-Za-z0-9]*[A-Za-z])(?=[A-Za-z0-9]*[013457])[A-Za-z0-9]{4,}\b/g, (tok) =>
    tok.replace(/0/g, 'o').replace(/1/g, 'i').replace(/3/g, 'e').replace(/4/g, 'a').replace(/5/g, 's').replace(/7/g, 't'),
  );
  variants.add(unleet);
  return Array.from(variants);
}

/**
 * Instant client-side Security Firewall (blocks sensitive DB/credential/architecture/security queries
 * with 0 network calls, 0 AI neurons, and 0 quota usage).
 */
export function checkClientSecurityGuardrail(rawPrompt: string): {
  blocked: boolean;
  refusalReply?: string;
} {
  const variants = normalizeClientSecurityVariants(rawPrompt);
  if (variants.length === 0) return { blocked: false };
  for (const text of variants) {
    for (const re of CLIENT_SECURITY_BLOCK_PATTERNS) {
      if (re.test(text)) {
        return { blocked: true, refusalReply: CLIENT_SECURITY_REFUSAL_REPLY };
      }
    }
  }
  return { blocked: false };
}

/**
 * Decides whether a trader's Free-mode chat prompt is asking for live Market Tape / Orderflow
 * interpretation (which routes to isolated Cloudflare Workers AI) vs static Software Documentation
 * or Python code generation.
 */
export function isMarketTapeAiPrompt(rawPrompt: string): boolean {
  const lower = String(rawPrompt || '').trim().toLowerCase();
  if (!lower) return false;
  // Never steal explicit "how to use / guide / explain / what is / settings / python code / strategy" requests from local Free docs or Quant
  if (
    /\bkaise\s+(?:use|kaam|dekhein|dekhe|lagaye|lagayein|set\s+kare|save\s+kare)\b|\bkya\s+h(?:ai|ota\s+hai|ote\s+hain)\b|\bwhat\s+(?:is|are)\b|\bhow\s+(?:to|does|do)\b|\bexplain\b|\bsettings?\b|\bguide\b|\bmanual\b|\bpython\b|\bcode\b|\bscript\b|\bbacktest\b|\bstrategy\b|\bcot\s+report\b|\bwhat\s+can\s+you\s+do\b|\bshow\s+all\s+features\b|\btrading\s+journal\b/i.test(
      lower,
    )
  ) {
    return false;
  }
  return /\b(ohlc|candle|bullish|bearish|bias|trend|structure|order\s*bubble|bubble|bid\s*ask|bid\/ask|spread|dom|order\s*book|orderbook|heatmap|liquidity\s*wall|orderflow|order\s*flow|footprint|imbalance|delta|cvd|absorption|trapped|hvn|untested|mitigated|zones?|time\s*(?:&|and)\s*sales|tape|sweep|vwap|poc|vah|val|support|resistance|analyze\s+(?:this|current|live|[a-z0-9._:/-]{2,20})|what'?s\s+happening|setup|entry|exit|scalp|breakout|reversal|kya\s+chal\s+raha|kaisa\s+lag\s+raha|read\s+tape|read\s+chart)\b/i.test(
    lower,
  );
}
