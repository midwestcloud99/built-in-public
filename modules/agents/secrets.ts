// A question that names a secret goes to a person, always: a password, PIN, code, key, token, or the number of a card, account or identity document.
// It does not matter how the question is put. There are no harmless forms, because each one tried also let a request through. README.md says what this cannot see.

/** Written plainly: small letters, no accents. A space may be left out where `?` follows it. */
const WORDS = [
  // Password with its usual misspellings, such as pasword, passwrod and passowrd, and with anything in front of it.
  '\\p{L}*pa?s+ ?\\p{L}?w\\p{L}{0,3}[dt]s?', 'pass ?(?:phrase|key|word|code)s?', 'pwd?s?', 'pswd?s?', 'passw', '\\p{L}*codes?', '\\p{L}*tokens?', '(?:pass|api|access|private|secret)?keys?', 'pins?', 't?h?otps?', '[2m]fa', '(?:2|two|multi) ?factor',
  'cvv2?', 'cvc2?', 'credentials?', 'creds', 'cookies?', '\\p{L}*secrets?', 'env', '(?:seed|recovery|backup|security|memorable) ?(?:phrase|word|question|answer|number)s?', '(?:log ?in|sign ?in|log ?on|bank|card|account|payment|access)s? (?:details|data|info|information)',
  'logins', '(?:id|card|account|passport|pin) ?numbers?', 'ssn', 'social security', 'iban', 'digits', 'maiden name', 'da(?:te|y) of birth', 'dob', 'birth ?(?:day|date)',
  // A few other languages.
  'passwort', 'kennwort', 'mot de passe', 'contrasena', 'senha', 'wachtwoord', 'parola',
].join('|');
const NAMED = new RegExp(`(?<!\\p{L})(?:${WORDS})(?!\\p{L})`, 'u'), INSIDE = /pass|pwd|code|token|key|pin|otp|secret|cvv|ssn/;
/** The number of one of these, with any words between. */
const NUMBER = /(?<!\p{L})(?:numbers?|no|nr|ids?)(?!\p{L})/u, OWNED = /(?<!\p{L})(?:cards?|accounts?|passports?|identity|bank|insurance|tax|licen[cs]es?|visa|mastercard|authenticator)(?!\p{L})/u;
/** The only exception: codes that a program shows to anyone. Only this word is passed over, so anything else in the question still counts. "One-time error code" is not one. */
const SHOWN = /(?<=(?:^|[^\p{L}-])(?:the|an?|any|which|what|this|that|same|exact|no|or|and) (?:https? )?(?:error|exit|status))[ _-]?codes?(?!\p{L})/gu;
/** Signs and digits that stand for a letter: p@ssw0rd. */
const STANDS_FOR: Record<string, string> = { '0': 'o', '1': 'i', '3': 'e', '4': 'a', '5': 's', '7': 't', '@': 'a', '$': 's', '!': 'i' };

export function namesSecret(question: string): boolean {
  const plain = question.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase().replace(/\s+/g, ' ').replace(SHOWN, '');
  return [plain, plain.replace(/[013457@$!]/g, c => STANDS_FOR[c]!)].some(q => {
    // Marks end a word, as in PIN/password, or stand inside one, as in pass*word. Both are looked at.
    const apart = q.replace(/[\p{P}\p{S}\s]+/gu, ' '), joined = q.replace(/(?<=[\p{L}\p{N}])[\p{P}\p{S}]+(?=[\p{L}\p{N}])/gu, '');
    // p a s s w o r d
    const spelled = apart.match(/(?<!\p{L})\p{L}(?: \p{L}){2,}(?!\p{L})/gu) ?? [];
    return NAMED.test(apart) || NAMED.test(joined) || spelled.some(s => INSIDE.test(s.replaceAll(' ', ''))) || (NUMBER.test(apart) && OWNED.test(apart));
  });
}
