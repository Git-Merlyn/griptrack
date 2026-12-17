import { authErrorMessage, SERVER_UNREACHABLE_MESSAGE } from './authErrorMessage';

describe('authErrorMessage', () => {
  it.each([
    'Network request failed',
    'Load failed (abcdefghijklmnop.supabase.co)',
    'Failed to fetch',
  ])('hides the platform wording and the server address: %s', (message) => {
    expect(authErrorMessage({ message })).toBe(SERVER_UNREACHABLE_MESSAGE);
  });

  it("treats supabase-js's retryable fetch error as unreachable", () => {
    expect(authErrorMessage({ name: 'AuthRetryableFetchError', message: '{}' })).toBe(SERVER_UNREACHABLE_MESSAGE);
  });

  it('keeps real answers and returns null without an error', () => {
    expect(authErrorMessage({ message: 'Invalid login credentials' })).toBe('Invalid login credentials');
    expect(authErrorMessage(null)).toBeNull();
  });
});
