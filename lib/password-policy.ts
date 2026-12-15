export const MIN_PASSWORD_LENGTH = 8;
export const MAX_PASSWORD_LENGTH = 128;
export const PASSWORD_REQUIREMENTS =
  `Use at least ${MIN_PASSWORD_LENGTH} characters, including an uppercase letter, a lowercase letter, a number and a special character such as a period.`;

const SPECIAL_CHARACTERS = "!@#$%^&*()_+-=[]{};:'\"\\|<>?,./`~";

export function isValidPassword(password: string): boolean {
  return password.length >= MIN_PASSWORD_LENGTH
    && password.length <= MAX_PASSWORD_LENGTH
    && /[A-Z]/.test(password)
    && /[a-z]/.test(password)
    && /[0-9]/.test(password)
    && [...password].some(character => SPECIAL_CHARACTERS.includes(character));
}
