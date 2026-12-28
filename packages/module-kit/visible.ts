/** Text as a person can check it. Whatever has no mark of its own is spelled out: only letters, numbers, punctuation, symbols, ordinary spaces and line breaks are left as they are.
 *  Unicode itself lists the letters and symbols that show nothing (Default_Ignorable_Code_Point). The empty Braille pattern is the one blank it counts as an ordinary symbol. */
export const visible = (s: string) => s.replace(/[^\p{L}\p{M}\p{N}\p{P}\p{S} \n\t]|\p{Default_Ignorable_Code_Point}|\u2800/gu, ch => `[U+${ch.codePointAt(0)!.toString(16).toUpperCase().padStart(4, '0')}]`);
