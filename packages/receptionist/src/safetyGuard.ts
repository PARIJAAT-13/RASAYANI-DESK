import type { ReceptionistLanguage, SafetyFlag } from './types.js';

export interface SafetyCheckResult {
  triggered: boolean;
  flag: SafetyFlag;
  language: ReceptionistLanguage;
  safeReply: string | null;
}

const TELUGU_SCRIPT_RE = /[\u0C00-\u0C7F]/;
const DEVANAGARI_SCRIPT_RE = /[\u0900-\u097F]/;

const HINGLISH_HINT_RE =
  /\b(kya|hai|hain|nahi|kitna|kitne|karo|karna|chahiye|aap|mera|meri|batao|bataiye|kab|kaise|mujhe|shukriya|dhanyavaad|kal|aaj|dawai|pet|sar|dard|kam)\b/i;

export function detectLanguageHeuristic(text: string): ReceptionistLanguage {
  if (TELUGU_SCRIPT_RE.test(text)) return 'Telugu';
  if (DEVANAGARI_SCRIPT_RE.test(text)) return 'Hindi';
  if (HINGLISH_HINT_RE.test(text)) return 'Hinglish';
  return 'English';
}

const MEDICAL_RED_FLAG_PATTERNS: RegExp[] = [
  // Pregnancy / post-partum
  /\b(pregnan(?:t|cy)|expecting\s+a\s+baby|trimester|garbhavati|garbhini|breastfeeding|nursing\s+mother)\b/i,
  /गर्भवती|प्रेग्नेंट|प्रेगनेंसी|गर्भ/,
  /గర్భవతి|గర్భం|ప్రెగ్నెంట్|బాలింత/,

  // Emergencies & acute symptoms
  /\b(emergency|urgent\s+help|chest\s+pain|heart\s+attack|cardiac|stroke|seizure|unconscious|faint(?:ed|ing)|severe\s+bleeding|heavy\s+bleeding|breathing\s+(?:trouble|problem|difficulty)|can(?:'t|not)\s+breathe|shortness\s+of\s+breath|anaphylaxis|severe\s+allergic|severe\s+side\s+effect|blood\s+vomit|poisoning)\b/i,
  /सीने\s*में\s*दर्द|सांस\s*लेने\s*में\s*तकलीफ|बेहोश|खून\s*बह\s*रहा|आपातकालीन|दिल\s*का\s*दौरा/,
  /ఛాతీ\s*నొప్పి|శ్వాస|రక్తస్రావం|స్పృహ|అత్యవసర/,

  // Post-surgery & high-risk medication interactions
  /\b(post[-\s]?surgery|after\s+surgery|recent\s+operation|insulin|blood\s+thinner|warfarin|bp\s+(?:medication|tablet|medicine)|blood\s+pressure\s+(?:medication|tablet)|chemotherapy|dialysis|kidney\s+failure|pacemaker)\b/i,
  /सर्जरी\s*के\s*बाद|ऑपरेशन\s*के\s*बाद|इंसुलिन|बीपी\s*की\s*दवा/,
  /సర్జరీ\s*తర్వాత|ఆపరేషన్\s*తర్వాత|ఇన్సులిన్|బీపీ\s*మందు/,
];

const DISCOUNT_PATTERNS: RegExp[] = [
  /\b(discount|coupon|promo\s*code|cheaper|bargain|concession|best\s+price|final\s+price|less\s+price|reduce\s+(?:the\s+)?price|price\s+negotiat\w*|kam\s+karo|kam\s+kijiye|sasta|chhoot|chut)\b/i,
  /\b(?:any|special|combo|festival|festive|package|cashback|free|new\s+year|diwali|first[-\s]?time)\s+offers?\b/i,
  /\boffers?\s+(?:on|for|available)\b/i,
  /\d+\s*%\s*off\b/i,
  /कम\s*करो|कम\s*कीजिए|छूट|डिस्काउंट|ऑफर|सस्ता/,
  /తగ్గింపు|డిస్కౌంట్|ఆఫర్|తక్కువ\s*ధర/,
];

export function buildSafeHandoffReply(
  flag: Exclude<SafetyFlag, 'none'>,
  language: ReceptionistLanguage,
  clinicName: string
): string {
  if (flag === 'medical_red_flag') {
    switch (language) {
      case 'Hindi':
        return `आपकी सुरक्षा हमारे लिए सबसे महत्वपूर्ण है। कृपया गंभीर या आपातकालीन स्थिति में तुरंत नजदीकी अस्पताल से संपर्क करें। मैंने आपका संदेश ${clinicName} के वैद्य/फ्रंट डेस्क टीम को भेज दिया है — हमारी टीम जल्द ही आपसे व्यक्तिगत रूप से संपर्क करेगी।`;
      case 'Telugu':
        return `మీ ఆరోగ్య భద్రత మాకు అత్యంత ముఖ్యం. అత్యవసర పరిస్థితి అయితే దయచేసి వెంటనే సమీప ఆసుపత్రిని సంప్రదించండి. నేను మీ సందేశాన్ని ${clinicName} వైద్యులు / ఫ్రంట్ డెస్క్ బృందానికి పంపించాను — మా బృందం త్వరలో మిమ్మల్ని సంప్రదిస్తుంది.`;
      case 'Hinglish':
        return `Aapki safety hamare liye sabse important hai. Agar koi emergency hai toh please turant nearest hospital se contact karein. Maine aapka message ${clinicName} ke Vaidya / front desk team ko forward kar diya hai — hamari team jald hi aapse personally baat karegi.`;
      default:
        return `Your safety is our top priority. If this is an urgent medical emergency, please seek immediate care at the nearest hospital. I have shared your message with our Vaidya and front desk team at ${clinicName} — a team member will follow up with you personally shortly.`;
    }
  }

  // discount_request
  switch (language) {
    case 'Hindi':
      return `धन्यवाद! मैं व्हाट्सऐप पर किसी भी विशेष छूट या ऑफर की पुष्टि नहीं कर सकता। मैंने आपका अनुरोध ${clinicName} के फ्रंट डेस्क/प्रबंधन टीम को भेज दिया है — वे जल्द ही आपसे संपर्क करके सही जानकारी देंगे।`;
    case 'Telugu':
      return `ధన్యవాదాలు! వాట్సాప్‌లో ప్రత్యేక తగ్గింపులు లేదా ఆఫర్లను నేను నిర్ధారించలేను. మీ అభ్యర్థనను ${clinicName} ఫ్రంట్ డెస్క్ / మేనేజ్‌మెంట్ బృందానికి పంపించాను — వారు త్వరలో మీతో మాట్లాడి సరైన వివరాలు తెలియజేస్తారు.`;
    case 'Hinglish':
      return `Thank you for asking! Main WhatsApp par koi unapproved discount ya offer confirm nahi kar sakta. Maine aapki request ${clinicName} ke front desk / management team ko forward kar di hai — woh jald hi aapse personally contact karenge.`;
    default:
      return `Thank you for reaching out! I'm unable to offer or confirm unapproved discounts over WhatsApp. I have forwarded your request to our front desk team at ${clinicName}, and they will follow up with you shortly.`;
  }
}

export function buildTwoTurnHandoffReply(
  language: ReceptionistLanguage,
  clinicName: string
): string {
  switch (language) {
    case 'Hindi':
      return `माफ कीजिए, मुझे इस सवाल का सटीक उत्तर उपलब्ध जानकारी में नहीं मिला। मैंने आपका संदेश ${clinicName} की फ्रंट डेस्क टीम को भेज दिया है — हमारी टीम जल्द ही आपसे संपर्क करेगी।`;
    case 'Telugu':
      return `క్షమించండి, ఈ ప్రశ్నకు ఖచ్చితమైన సమాధానం నా వద్ద అందుబాటులో లేదు. మీ సందేశాన్ని ${clinicName} ఫ్రంట్ డెస్క్ బృందానికి పంపించాను — వారు త్వరలో మిమ్మల్ని సంప్రదిస్తారు.`;
    case 'Hinglish':
      return `Sorry, is sawaal ki exact detail mere paas available nahi hai. Maine aapka message ${clinicName} ke front desk team ko forward kar diya hai — woh jald hi aapse contact karenge.`;
    default:
      return `I don't have the exact verified details for that handy. I've passed your enquiry to our front desk team at ${clinicName}, and someone will assist you shortly.`;
  }
}

/**
 * Deterministic multilingual clinical safety & discount guard that runs BEFORE the LLM.
 */
export function checkSafetyAndDiscount(
  text: string,
  clinicName = 'Rasayani Ayurveda, Hyderabad'
): SafetyCheckResult {
  const language = detectLanguageHeuristic(text);

  if (MEDICAL_RED_FLAG_PATTERNS.some((re) => re.test(text))) {
    return {
      triggered: true,
      flag: 'medical_red_flag',
      language,
      safeReply: buildSafeHandoffReply('medical_red_flag', language, clinicName),
    };
  }

  if (DISCOUNT_PATTERNS.some((re) => re.test(text))) {
    return {
      triggered: true,
      flag: 'discount_request',
      language,
      safeReply: buildSafeHandoffReply('discount_request', language, clinicName),
    };
  }

  return {
    triggered: false,
    flag: 'none',
    language,
    safeReply: null,
  };
}
