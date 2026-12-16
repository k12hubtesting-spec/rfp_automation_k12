export interface PasswordComplexityResult {
  valid: boolean;
  checks: {
    minLength: boolean;
    hasUppercase: boolean;
    hasSpecialChar: boolean;
  };
  error: string | null;
}

export const PASSWORD_POLICY_MESSAGE =
  "Password must be at least 8 characters and include at least 1 uppercase letter and 1 special character.";

export function validatePasswordComplexity(password: string): PasswordComplexityResult {
  const minLength = password.length >= 8;
  const hasUppercase = /[A-Z]/.test(password);
  const hasSpecialChar = /[^A-Za-z0-9\s]/.test(password);
  const valid = minLength && hasUppercase && hasSpecialChar;
  return {
    valid,
    checks: { minLength, hasUppercase, hasSpecialChar },
    error: valid ? null : PASSWORD_POLICY_MESSAGE,
  };
}

export interface ProfileFieldErrors {
  firstName?: string;
  middleName?: string;
  lastName?: string;
}

export function validateProfileFields(input: {
  firstName: string;
  middleName?: string;
  lastName: string;
}): { valid: boolean; errors: ProfileFieldErrors; trimmed: { firstName: string; middleName: string; lastName: string } } {
  const firstName = input.firstName.trim();
  const middleName = (input.middleName ?? "").trim();
  const lastName = input.lastName.trim();
  const errors: ProfileFieldErrors = {};

  if (!firstName) {
    errors.firstName = "First name is required.";
  } else if (firstName.length > 80) {
    errors.firstName = "First name must be 80 characters or fewer.";
  }

  if (middleName.length > 80) {
    errors.middleName = "Middle name must be 80 characters or fewer.";
  }

  if (!lastName) {
    errors.lastName = "Last name is required.";
  } else if (lastName.length > 80) {
    errors.lastName = "Last name must be 80 characters or fewer.";
  }

  return {
    valid: Object.keys(errors).length === 0,
    errors,
    trimmed: { firstName, middleName, lastName },
  };
}
