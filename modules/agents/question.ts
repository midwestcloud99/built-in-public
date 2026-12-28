// Which question from a model may be shown. The page shows it as plain text and never as a link, so the aim is that ordinary questions pass and that none holds something to open or call.
// It must not name a secret either. That rule is in secrets.ts. README.md says what gets through.

import { namesSecret } from './secrets.ts';

/** Characters nobody sees. */
export const HIDDEN = '\\p{Default_Ignorable_Code_Point}\\p{Cf}\\u2800\\x00-\\x08\\x0e-\\x1f\\x7f-\\x84\\x86-\\x9f';
const UNSEEN = new RegExp(`[${HIDDEN}]`, 'u');

/** Every two-letter country ending, and the other endings that are common or reserved for private networks. The full list has over a thousand and changes. */
const COUNTRIES = 'ac|ad|ae|af|ag|ai|al|am|ao|aq|ar|as|at|au|aw|ax|az|ba|bb|bd|be|bf|bg|bh|bi|bj|bm|bn|bo|br|bs|bt|bw|by|bz|ca|cc|cd|cf|cg|ch|ci|ck|cl|cm|cn|co|cr|cu|cv|cw|cx|cy|cz|de|dj|dk|dm|do|dz|ec|ee|eg|er|es|et|eu|fi|fj|fk|fm|fo|fr|ga|gd|ge|gf|gg|gh|gi|gl|gm|gn|gp|gq|gr|gs|gt|gu|gw|gy|hk|hm|hn|hr|ht|hu|id|ie|il|im|in|io|iq|ir|is|it|je|jm|jo|jp|ke|kg|kh|ki|km|kn|kp|kr|kw|ky|kz|la|lb|lc|li|lk|lr|ls|lt|lu|lv|ly|ma|mc|me|mg|mh|mk|ml|mm|mn|mo|mp|mq|mr|ms|mt|mu|mv|mw|mx|my|mz|na|nc|ne|nf|ng|ni|nl|no|np|nr|nu|nz|om|pa|pe|pf|pg|ph|pk|pm|pn|pr|pt|pw|qa|re|ro|ru|rw|sa|sb|sc|sd|se|sg|si|sk|sl|sm|sn|so|sr|ss|st|su|sv|sx|sy|sz|tc|td|tf|tg|th|tj|tk|tl|tm|tn|to|tr|tt|tv|tw|tz|ua|ug|uk|us|uy|uz|va|vc|ve|vg|vi|vn|vu|wf|ws|ye|yt|za|zm|zw';
const COMMON = 'com|org|info|biz|edu|gov|mil|int|app|dev|web|site|online|shop|store|cloud|xyz|top|club|live|link|click|page|tech|pro|name|mobi|arpa|support|help|services|email|network|systems|solutions|agency|company|world|today|space|website|digital|group|team|work|works|zone|center|blog|news|media|life|host|hosting|security|software|download|icu|vip|win|bid|loan|test|example|local|internal|localhost|lan|corp|intranet';
/** File names and products, not places. A few of these are also endings of real addresses. */
const FILES = 'js|ts|jsx|tsx|css|docx?|docm|xls[xmb]?|pptx?|pdf|txt|rtf|csv|html?|xml|json|log|ini|cfg|exe|msi|dll|bat|cmd|ps1|py|sh|md|pst|ost|eml|msg|ics|zip|rar|iso|dmg|png|jpe?g|gif|bmp|tiff?|svg|mp[34]|mov|wav|vsdx?|accdb|mdb|dwg|rdp|lnk|tmp|bak';
const LABEL = '[\\p{L}\\p{N}\\p{M}_-]', END = `(?!${LABEL})`;
const PLACES = [
  // A scheme, whichever way its slashes lean, and two slashes that start an address or a shared folder. One letter is a drive, such as C:\Users.
  /[a-z][a-z0-9+.-]+:\s*[\\/]/iu, /(?:https?|ftps?|mailto|tel|sms|callto)\s*:/iu, /[\\/]\s?[\\/]/u, /\bwww\d?\b/iu, /\blocalhost\s*[:/\\]/iu,
  // Mail addresses.
  new RegExp(`${LABEL}@\\p{L}`, 'u'), new RegExp(`${LABEL}\\s*[([{]\\s*at\\s*[)\\]}]\\s*\\p{L}`, 'iu'),
  // name.ending, with .net only in small letters, because ASP.NET is a product. An ending in another script is a real one too.
  new RegExp(`${LABEL}\\.(?:${COUNTRIES}|${COMMON}|xn--[a-z0-9-]+|(?=\\p{L}{2})[^\\x00-\\u024f]{2,})${END}`, 'iu'), new RegExp(`${LABEL}\\.net${END}`, 'u'),
  // Taken apart: "name .com", "name . com", "name[.]com", "name dot com". Not "in .com", which is about an ending.
  new RegExp(`(?<!\\b(?:a|an|in|the|with|or|and|is|no))\\s\\.\\s?(?:com|org|info|biz)${END}`, 'iu'), new RegExp(`[([{]\\s*(?:\\.|dot)\\s*[)\\]}]\\s*\\p{L}`, 'iu'), new RegExp(`\\sdot\\s(?:com|org|net|info|biz|co|io)${END}`, 'iu'),
  // Any other name.ending with something behind it, except files: "Node.js/React".
  new RegExp(`${LABEL}\\.(?!(?:${FILES})[/\\\\])\\p{L}{2,}[/\\\\]\\S`, 'iu'), new RegExp(`${LABEL}\\.\\p{L}{2,}:\\d`, 'iu'),
];
/** Four numbers up to 255, unless the words before say that it is a version. */
const NUMERIC = /(?<![\d.])(?:(?:25[0-5]|2[0-4]\d|1?\d?\d)\.){3}(?:25[0-5]|2[0-4]\d|1?\d?\d)(?![\d.]*\d)/gu, VERSION = /\b(?:version|release|build|firmware|driver|update|v)\s*(?:number|is|to|from)?\s*(?:[\d.]+(?:\s*,\s*|\s+(?:or|and|to)\s+))*$/iu;

/** Dates and times are the ordinary reason for many digits in a row. */
const DATES = /(?<!\d)(?:19|20)\d\d([-/.])\d\d?\1\d\d?(?!\d)|(?<!\d[-/. ]?)\d\d?([-/.])\d\d?\2(?:\d\d){1,2}(?![-/. ]?\d)|(?<![\d:])\d\d?:\d\d(?::\d\d)?(?![:\d])/gu;
/** Digits with at most three other characters between them, as a person would read out one number. */
const RUN = /[+(]?\p{Nd}(?:[\s\p{P}\p{S}]{0,3}\p{Nd})+/gu;
/** The number names a thing. Then it is not one to call, however long it is. */
const THING = /\b(?:serial|error|code|asset|ticket|case|build|version|order|licen[cs]e|key|reference|id|event|request|incident|kb)\s*(?:number|no\.?|code|id|is|was|key)?\s*[:#("']?\s*$/iu;
/** What invites a call, and up to four words later the number. */
const CALL = /\b(?:call|dial|ring|whatsapp|hotline|helpline|call(?:ing|back))\b(?:\W+[\p{L}'-]+){0,4}\W*$|\b(?:phone|telephone|tel|mobile|sms|text)\b(?:\W+(?:us|me|at|on|to|the|this|number|help|desk|is|now|back)\b){0,4}\W*$/iu;
function holdsPhone(q: string): boolean {
  const text = q.replace(DATES, ' then ');
  return [...text.matchAll(RUN)].some(({ 0: run, index }) => {
    const before = text.slice(0, index), groups = run.match(/\p{Nd}+/gu)!, digits = groups.join('').length;
    if (digits < 7 || digits > 15) return false;
    if (run[0] === '+') return true;
    if (THING.test(before)) return false;
    if (CALL.test(before)) return true;
    // Without such a word, only a number written the way phone numbers are: three groups or more. A comma makes it a list, and a single digit inside makes it a version.
    return digits >= 9 && !run.includes(',') && groups.length >= 3 && groups.length <= 6 && groups.slice(1).every(g => g.length >= 2 && g.length <= 4) && groups[0]!.length <= 4;
  });
}
/** True if it holds something to open, or a number to call. */
export function leadsSomewhere(question: string): boolean {
  // Full-width letters, digits and dots become plain ones. Some languages write the dot as a small circle.
  const q = question.normalize('NFKC').replace(/[\u3002\uff61]/g, '.');
  return PLACES.some(p => p.test(q)) || [...q.matchAll(NUMERIC)].some(m => !VERSION.test(q.slice(0, m.index))) || holdsPhone(q);
}
/** Letters of two alphabets in one word look like a word they are not. The Greek letter for micro is ordinary. */
const MIXED = /(?=\p{L}*\p{sc=Latin})\p{L}*(?!\u03bc)[\p{sc=Cyrillic}\p{sc=Greek}]/u;
/** One question with at least two words, all of it visible, with nothing in it to open or call, and no secret named. */
export const showable = (q: string) => /^[^\p{C}?]+\?$/u.test(q) && q.split(/\s+/).filter(w => /\p{L}/u.test(w)).length >= 2 && !UNSEEN.test(q) && !leadsSomewhere(q) && !MIXED.test(q.normalize('NFKC')) && !namesSecret(q);
