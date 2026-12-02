type ProviderError = {
  status?: number;
  code?: string;
  message?: string;
};

function asProviderError(error: unknown): ProviderError | null {
  return typeof error === 'object' ? error : null;
}

export function isDuplicateEmailError(error: unknown): boolean {
  const candidate = asProviderError(error);

  if (!candidate) {
    return false;
  }

  if (candidate.code === 'email_exists') {
    return true;
  }

  if (candidate.status === 422 || candidate.status === 400) {
    const message = candidate.message?.toLowerCase() ?? '';

    return (
      message.includes('already registered') ||
      message.includes('already exists') ||
      message.includes('already been registered')
    );
  }

  return false;
}

export function isWeakPasswordError(error: unknown): boolean {
  const candidate = asProviderError(error);

  return (
    candidate?.code === 'weak_password' ||
    (candidate?.status === 422 &&
      (candidate.message?.toLowerCase() ?? '').includes('password'))
  );
}

export function isClientProviderError(error: unknown): boolean {
  const status = asProviderError(error)?.status;

  return typeof status === 'number' && status >= 400 && status < 500;
}
