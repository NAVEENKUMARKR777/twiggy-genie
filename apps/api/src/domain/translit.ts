/**
 * Devanagari → romanized Hinglish, the way people type it ("हाँ, कर दो" → "haan, kar do").
 *
 * Speech-to-text sometimes answers Hindi in Devanagari, and people may type it. The rule-based parts
 * of Genie (yes/no, budgets, spice, allergies) read Latin text, so they see this transliteration.
 * It follows Hindi pronunciation: the inherent "a" is dropped at the end of words and in the middle
 * where Hindi drops it (बिरयानी → biryani, मूंगफली → mungphali).
 */

/** "क k ख kh" → { क: "k", ख: "kh" } */
function table(spec: string): Record<string, string> {
  const parts = spec.trim().split(/\s+/);
  const out: Record<string, string> = {};
  for (let i = 0; i + 1 < parts.length; i += 2) out[parts[i]!] = parts[i + 1]!;
  return out;
}

const CONSONANTS = table(`
  क k  ख kh  ग g  घ gh  ङ n   च ch  छ chh  ज j  झ jh  ञ n
  ट t  ठ th  ड d  ढ dh  ण n   त t   थ th   द d  ध dh  न n
  प p  फ ph  ब b  भ bh  म m   य y   र r    ल l  ळ l   व v
  श sh  ष sh  स s  ह h
`);

/** Consonant + nukta (़) → the borrowed sound: ज़ → z, फ़ → f, ड़ → r. NFC keeps these decomposed. */
const NUKTA: Record<string, string> = { k: "q", j: "z", d: "r", dh: "rh", ph: "f" };

const VOWELS = table("अ a  आ aa  इ i  ई ee  उ u  ऊ oo  ऋ ri  ए e  ऐ ai  ओ o  औ au  ऍ e  ऑ o");

/** Vowel signs after a consonant. Long vowels are written short, as Hinglish usually is. */
const MATRAS = table("ा a  ि i  ी i  ु u  ू u  ृ ri  े e  ै ai  ो o  ौ au  ॅ e  ॉ o");

const HALANT = "्";
const NUKTA_SIGN = "़";
const NASALS = new Set(["ं", "ँ"]);
const VISARGA = "ः";

interface Syllable {
  consonant: string;
  vowel: string;
  /** The vowel is the inherent "a", which Hindi often drops. */
  schwa: boolean;
  nasal: boolean;
}

function romanizeWord(word: string): string {
  const syllables: Syllable[] = [];
  const last = () => syllables[syllables.length - 1];
  for (const ch of word.normalize("NFC")) {
    const consonant = CONSONANTS[ch];
    if (consonant) {
      syllables.push({ consonant, vowel: "a", schwa: true, nasal: false });
    } else if (ch === NUKTA_SIGN && last()) {
      const s = last()!;
      s.consonant = NUKTA[s.consonant] ?? s.consonant;
    } else if (MATRAS[ch] && last()) {
      Object.assign(last()!, { vowel: MATRAS[ch], schwa: false });
    } else if (ch === HALANT && last()) {
      Object.assign(last()!, { vowel: "", schwa: false });
    } else if (VOWELS[ch]) {
      syllables.push({ consonant: "", vowel: VOWELS[ch]!, schwa: false, nasal: false });
    } else if (NASALS.has(ch) && last()) {
      last()!.nasal = true;
    } else if (ch === VISARGA && last()) {
      last()!.vowel += "h";
    }
  }
  if (!syllables.length) return word;

  // Hindi drops the final inherent "a" (कर → kar) except in one-syllable words (न → na).
  const end = syllables[syllables.length - 1]!;
  if (syllables.length > 1 && end.schwa && !end.nasal) Object.assign(end, { vowel: "", schwa: false });
  // …and a medial one between a vowel-final syllable and a full one (बिरयानी → biryani).
  for (let i = 1; i < syllables.length - 1; i++) {
    const s = syllables[i]!;
    const before = syllables[i - 1]!;
    const after = syllables[i + 1]!;
    if (s.schwa && !s.nasal && before.vowel && after.consonant && after.vowel) {
      Object.assign(s, { vowel: "", schwa: false });
    }
  }

  let out = "";
  syllables.forEach((s, i) => {
    const prev = syllables[i - 1];
    // A vowel after "i" glides: चाहिए → chahiye, लिए → liye.
    const glide = !s.consonant && prev && /i$/.test(prev.vowel) && /^[ae]/.test(s.vowel) ? "y" : "";
    // A nasal long "a" at the end reads as "aan" (हाँ → haan, यहाँ → yahaan).
    const vowel = s.nasal && s.vowel === "a" && i === syllables.length - 1 && !s.schwa ? "aa" : s.vowel;
    out += s.consonant + glide + vowel + (s.nasal ? "n" : "");
  });
  return out;
}

/** English words written in Devanagari come back as English (ऑर्डर → "ordar" → "order"). */
const LOANWORDS = table(`
  ordar order  kanfarm confirm  kanpharm confirm  kainsal cancel  kensal cancel  kainsil cancel
  plij please  pliz please  oke ok  okke ok  minat minute  minats minutes  bajat budget
  vej veg  elarji allergy  spaisi spicy  dilivari delivery  dilivri delivery  kart cart
  chikan chicken  pijja pizza  barger burger  sainduich sandwich  kek cake
`);

const DEVANAGARI = /[\u0900-\u097F]/;

export function hasDevanagari(text: string): boolean {
  return DEVANAGARI.test(text);
}

/** Romanizes Devanagari words and digits; other text is left as it is. */
export function romanizeHindi(text: string): string {
  if (!hasDevanagari(text)) return text;
  return text
    .replace(/[०-९]/g, (d) => String(d.charCodeAt(0) - 0x0966))
    .replace(/[।॥]/g, ".")
    .replace(/[\u0900-\u097F]+/g, (word) => {
      const latin = romanizeWord(word);
      return LOANWORDS[latin] ?? latin;
    });
}
