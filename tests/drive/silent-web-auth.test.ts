import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  DriveClient,
  clearAllCachedChromeAuthTokens,
  getChromeDriveAuthToken,
  readWebAuthSession,
  removeCachedChromeAuthToken,
} from '../../src/drive/drive-client.js';
import { DRIVE_FILE_SCOPE, STORAGE_KEYS } from '../../src/types.js';

const RAW_REDIRECT_URI = 'https://olghecggjjkmmaoieghnfkjmfhfambkp.chromiumapp.org/';
const WEB_CLIENT_ID = '111-webapp.apps.googleusercontent.com';
const CUSTOM_CLIENT_ID = '999-byo.apps.googleusercontent.com';
const DIA_BRANDS = [
  { brand: 'Not.A/Brand', version: '24' },
  { brand: 'Chromium', version: '158' },
];
const EGO_BRANDS = [
  { brand: 'Not:A-Brand', version: '8' },
  { brand: 'Chromium', version: '156' },
  { brand: 'Google Chrome', version: '156' },
];
const CHROME_BRANDS = [
  { brand: 'Chromium', version: '158' },
  { brand: 'Google Chrome', version: '158' },
];

type WebAuthResponder = (
  details: chrome.identity.WebAuthFlowDetails,
  url: URL,
) => Promise<string>;

function memoryArea(store: Record<string, unknown>) {
  return {
    get: async (key: string) => (key in store ? { [key]: store[key] } : {}),
    set: async (items: Record<string, unknown>) => {
      Object.assign(store, items);
    },
    remove: async (key: string) => {
      delete store[key];
    },
  };
}

function tokenRedirect(url: URL, token: string): string {
  const state = url.searchParams.get('state')!;
  return `${RAW_REDIRECT_URI}#access_token=${token}&token_type=Bearer&expires_in=3599&state=${encodeURIComponent(state)}`;
}

function errorRedirect(url: URL, error: string): string {
  const state = url.searchParams.get('state')!;
  return `${RAW_REDIRECT_URI}#error=${error}&state=${encodeURIComponent(state)}`;
}

/**
 * Installs a fake `chrome` runtime. By default interactive flows return
 * `interactive-tok-<n>` and silent flows return `silent-tok-<n>`.
 */
function installChrome(params: {
  brands?: Array<{ brand: string; version: string }> | null;
  getAuthToken?: (details: unknown) => Promise<unknown>;
  respond?: WebAuthResponder;
  aboutEmail?: string | null;
}) {
  const sessionStore: Record<string, unknown> = {};
  const localStore: Record<string, unknown> = {};
  let seq = 0;
  const respond: WebAuthResponder =
    params.respond ??
    (async (details, url) => {
      seq += 1;
      return tokenRedirect(
        url,
        `${details.interactive ? 'interactive' : 'silent'}-tok-${seq}`,
      );
    });
  const launchWebAuthFlow = vi.fn(async (details: chrome.identity.WebAuthFlowDetails) =>
    respond(details, new URL(details.url)),
  );
  const getAuthToken = vi.fn(
    params.getAuthToken ??
      (async () => {
        throw new Error('getAuthToken must not be called in this browser');
      }),
  );
  const aboutEmail = params.aboutEmail === undefined ? 'reader@example.com' : params.aboutEmail;
  const fetchSpy = vi.fn(async (input: RequestInfo | URL) => {
    const url = new URL(String(input));
    if (url.pathname === '/drive/v3/about' && aboutEmail !== null) {
      return new Response(JSON.stringify({ user: { emailAddress: aboutEmail } }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }
    return new Response('{}', { status: 403 });
  });

  vi.stubGlobal(
    'navigator',
    params.brands === null
      ? {}
      : { userAgentData: { brands: params.brands ?? DIA_BRANDS } },
  );
  vi.stubGlobal('fetch', fetchSpy);
  vi.stubGlobal('chrome', {
    runtime: {
      getManifest: () => ({
        oauth2: {
          client_id: '222-chromeext.apps.googleusercontent.com',
          scopes: [DRIVE_FILE_SCOPE],
        },
      }),
    },
    identity: {
      getAuthToken,
      getRedirectURL: () => RAW_REDIRECT_URI,
      launchWebAuthFlow,
      removeCachedAuthToken: vi.fn(async () => undefined),
      clearAllCachedAuthTokens: vi.fn(async () => undefined),
    },
    storage: {
      session: memoryArea(sessionStore),
      local: memoryArea(localStore),
    },
  });

  /** Simulates the 1-hour token expiry or a browser restart (session storage wiped). */
  const expireSessionToken = async () => {
    const cached = sessionStore[STORAGE_KEYS.webAuthToken] as { token: string } | undefined;
    if (cached) {
      await removeCachedChromeAuthToken(cached.token);
    }
  };

  return {
    launchWebAuthFlow,
    getAuthToken,
    fetchSpy,
    sessionStore,
    localStore,
    expireSessionToken,
  };
}

const builtIn = (interactive: boolean, extra: Record<string, unknown> = {}) =>
  getChromeDriveAuthToken({ interactive, webAuthClientId: WEB_CLIENT_ID, ...extra });

async function expectAuthRequired(promise: Promise<unknown>) {
  await expect(promise).rejects.toMatchObject({ status: 401, code: 'AUTH_REQUIRED' });
}

afterEach(async () => {
  await clearAllCachedChromeAuthTokens();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('launchWebAuthFlow prompt=none silent refresh', () => {
  it('never silently refreshes on a fresh install (no webAuthSession marker)', async () => {
    const env = installChrome({});
    await clearAllCachedChromeAuthTokens();

    await expectAuthRequired(builtIn(false));
    await expectAuthRequired(builtIn(false));

    expect(env.launchWebAuthFlow).not.toHaveBeenCalled();
    expect(env.getAuthToken).not.toHaveBeenCalled();
    expect(env.localStore).toEqual({});
  });

  it('records a non-secret webAuthSession marker with the Drive about email after interactive sign-in', async () => {
    const env = installChrome({});
    await clearAllCachedChromeAuthTokens();

    await expect(builtIn(true)).resolves.toBe('interactive-tok-1');

    expect(env.localStore[STORAGE_KEYS.webAuthSession]).toEqual({
      clientId: WEB_CLIENT_ID,
      isCustomClient: false,
      loginHint: 'reader@example.com',
    });
    expect(JSON.stringify(env.localStore)).not.toContain('interactive-tok-1');
    const [aboutUrl, aboutInit] = env.fetchSpy.mock.calls[0] as unknown as [string, RequestInit];
    expect(new URL(aboutUrl).searchParams.get('fields')).toBe('user(emailAddress)');
    expect(new URL(aboutUrl).origin + new URL(aboutUrl).pathname).toBe(
      'https://www.googleapis.com/drive/v3/about',
    );
    expect(new Headers(aboutInit.headers).get('authorization')).toBe('Bearer interactive-tok-1');
    // The interactive flow URL carries no prompt=none.
    const interactiveUrl = new URL(env.launchWebAuthFlow.mock.calls[0]![0].url);
    expect(interactiveUrl.searchParams.get('prompt')).toBeNull();
    expect(interactiveUrl.searchParams.get('login_hint')).toBeNull();
  });

  it('keeps the marker without loginHint when the about lookup fails', async () => {
    const env = installChrome({ aboutEmail: null });
    await clearAllCachedChromeAuthTokens();

    await builtIn(true);
    expect(env.localStore[STORAGE_KEYS.webAuthSession]).toEqual({
      clientId: WEB_CLIENT_ID,
      isCustomClient: false,
    });

    await env.expireSessionToken();
    await expect(builtIn(false)).resolves.toBe('silent-tok-2');
    const silentUrl = new URL(env.launchWebAuthFlow.mock.calls[1]![0].url);
    expect(silentUrl.searchParams.get('prompt')).toBe('none');
    expect(silentUrl.searchParams.has('login_hint')).toBe(false);
  });

  it('renews an expired Dia token silently with prompt=none, login_hint, and JS-redirect friendly options', async () => {
    const env = installChrome({});
    await clearAllCachedChromeAuthTokens();
    await builtIn(true);
    await env.expireSessionToken();

    await expect(builtIn(false)).resolves.toBe('silent-tok-2');

    expect(env.launchWebAuthFlow).toHaveBeenCalledTimes(2);
    const details = env.launchWebAuthFlow.mock.calls[1]![0];
    expect(details).toMatchObject({
      interactive: false,
      abortOnLoadForNonInteractive: false,
      timeoutMsForNonInteractive: 4000,
    });
    const url = new URL(details.url);
    expect(url.searchParams.get('prompt')).toBe('none');
    expect(url.searchParams.get('login_hint')).toBe('reader@example.com');
    expect(url.searchParams.get('client_id')).toBe(WEB_CLIENT_ID);
    expect(url.searchParams.get('scope')).toBe(DRIVE_FILE_SCOPE);
    expect(url.searchParams.get('response_type')).toBe('token');

    // The refreshed token is cached in chrome.storage.session only.
    expect(env.sessionStore[STORAGE_KEYS.webAuthToken]).toMatchObject({
      token: 'silent-tok-2',
      clientId: WEB_CLIENT_ID,
      isCustomClient: false,
    });
    expect(JSON.stringify(env.localStore)).not.toContain('silent-tok-2');
    await expect(builtIn(false)).resolves.toBe('silent-tok-2');
    expect(env.launchWebAuthFlow).toHaveBeenCalledTimes(2);
    expect(env.getAuthToken).not.toHaveBeenCalled();
  });

  it('retries once with plain { url, interactive: false } when the runtime rejects the non-interactive options', async () => {
    const seen: chrome.identity.WebAuthFlowDetails[] = [];
    const env = installChrome({
      respond: async (details, url) => {
        seen.push(details);
        if (details.interactive) {
          return tokenRedirect(url, 'interactive-tok');
        }
        if ('abortOnLoadForNonInteractive' in details) {
          throw new Error(
            "Error in invocation of identity.launchWebAuthFlow: Unexpected property: 'abortOnLoadForNonInteractive'.",
          );
        }
        return tokenRedirect(url, 'legacy-silent-tok');
      },
    });
    await clearAllCachedChromeAuthTokens();
    await builtIn(true);
    await env.expireSessionToken();

    await expect(builtIn(false)).resolves.toBe('legacy-silent-tok');
    expect(seen).toHaveLength(3);
    expect(seen[2]).toEqual({ url: seen[1]!.url, interactive: false });
    expect(new URL(seen[2]!.url).searchParams.get('prompt')).toBe('none');
  });

  it('shares one silent flow between concurrent callers of the same client', async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const env = installChrome({
      respond: async (details, url) => {
        if (details.interactive) {
          return tokenRedirect(url, 'interactive-tok');
        }
        await gate;
        return tokenRedirect(url, 'shared-silent-tok');
      },
    });
    await clearAllCachedChromeAuthTokens();
    await builtIn(true);
    await env.expireSessionToken();

    const callers = Promise.all([builtIn(false), builtIn(false), builtIn(false)]);
    await vi.waitFor(() => expect(env.launchWebAuthFlow).toHaveBeenCalledTimes(2));
    release();

    await expect(callers).resolves.toEqual([
      'shared-silent-tok',
      'shared-silent-tok',
      'shared-silent-tok',
    ]);
    expect(env.launchWebAuthFlow).toHaveBeenCalledTimes(2);
  });

  it('returns AUTH_REQUIRED on silent failure, cools down for 30s, and an interactive sign-in clears the cooldown', async () => {
    let silentOutcome: 'login_required' | 'offline' | 'ok' = 'login_required';
    let seq = 0;
    const env = installChrome({
      respond: async (details, url) => {
        seq += 1;
        if (details.interactive) {
          return tokenRedirect(url, `interactive-tok-${seq}`);
        }
        if (silentOutcome === 'offline') {
          throw new Error('User interaction required.');
        }
        return silentOutcome === 'login_required'
          ? errorRedirect(url, 'login_required')
          : tokenRedirect(url, `silent-tok-${seq}`);
      },
    });
    let nowMs = 1_000_000;
    vi.spyOn(Date, 'now').mockImplementation(() => nowMs);
    await clearAllCachedChromeAuthTokens();
    await builtIn(true);
    await env.expireSessionToken();

    // Google session expired: prompt=none answers login_required.
    await expectAuthRequired(builtIn(false));
    expect(env.launchWebAuthFlow).toHaveBeenCalledTimes(2);

    // Within the cooldown, repeated popup opens do not run the flow again.
    nowMs += 29_000;
    silentOutcome = 'ok';
    await expectAuthRequired(builtIn(false));
    expect(env.launchWebAuthFlow).toHaveBeenCalledTimes(2);

    // After the cooldown, the next status check tries again (offline this time).
    nowMs += 2_000;
    silentOutcome = 'offline';
    await expectAuthRequired(builtIn(false));
    expect(env.launchWebAuthFlow).toHaveBeenCalledTimes(3);
    await expectAuthRequired(builtIn(false));
    expect(env.launchWebAuthFlow).toHaveBeenCalledTimes(3);

    // An interactive SIGN_IN clears the cooldown on entry and retries silently first;
    // when Google still needs the user, the popup opens.
    silentOutcome = 'login_required';
    await expect(builtIn(true)).resolves.toBe('interactive-tok-5');
    expect(env.launchWebAuthFlow.mock.calls[3]![0].interactive).toBe(false);
    expect(env.launchWebAuthFlow.mock.calls[4]![0].interactive).toBe(true);

    // The successful interactive sign-in leaves no cooldown: the next expiry refreshes silently.
    silentOutcome = 'ok';
    await env.expireSessionToken();
    await expect(builtIn(false)).resolves.toBe('silent-tok-6');
    expect(env.launchWebAuthFlow).toHaveBeenCalledTimes(6);

    // Within a fresh cooldown, an interactive SIGN_IN still bypasses it and can stay popup-free.
    await env.expireSessionToken();
    silentOutcome = 'offline';
    await expectAuthRequired(builtIn(false));
    expect(env.launchWebAuthFlow).toHaveBeenCalledTimes(7);
    silentOutcome = 'ok';
    await expect(builtIn(true)).resolves.toBe('silent-tok-8');
    expect(env.launchWebAuthFlow).toHaveBeenCalledTimes(8);
  });

  it('never refreshes after explicit sign-out, and allowSilentRefresh: false reads only cached tokens', async () => {
    const env = installChrome({});
    await clearAllCachedChromeAuthTokens();
    await builtIn(true);
    await env.expireSessionToken();

    // Sign-out style read: the marker exists but no silent flow may run.
    await expectAuthRequired(builtIn(false, { allowSilentRefresh: false }));
    expect(env.launchWebAuthFlow).toHaveBeenCalledTimes(1);

    await clearAllCachedChromeAuthTokens();
    expect(env.localStore[STORAGE_KEYS.webAuthSession]).toBeUndefined();
    await expect(readWebAuthSession()).resolves.toBeNull();

    await expectAuthRequired(builtIn(false));
    expect(env.launchWebAuthFlow).toHaveBeenCalledTimes(1);
  });

  it('discards a silent refresh that finishes after sign-out', async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const env = installChrome({
      respond: async (details, url) => {
        if (details.interactive) {
          return tokenRedirect(url, 'interactive-tok');
        }
        await gate;
        return tokenRedirect(url, 'late-silent-tok');
      },
    });
    await clearAllCachedChromeAuthTokens();
    await builtIn(true);
    await env.expireSessionToken();

    const pending = builtIn(false);
    await vi.waitFor(() => expect(env.launchWebAuthFlow).toHaveBeenCalledTimes(2));
    await clearAllCachedChromeAuthTokens();
    release();

    await expectAuthRequired(pending);
    expect(env.sessionStore[STORAGE_KEYS.webAuthToken]).toBeUndefined();
    await expectAuthRequired(builtIn(false));
    expect(env.launchWebAuthFlow).toHaveBeenCalledTimes(2);
  });

  it('scopes the marker to its client: built-in and custom clients never refresh each other', async () => {
    const env = installChrome({});
    await clearAllCachedChromeAuthTokens();

    // Signed in with the built-in Web client only.
    await builtIn(true);
    await expectAuthRequired(
      getChromeDriveAuthToken({ interactive: false, customWebAuthClientId: CUSTOM_CLIENT_ID }),
    );
    expect(env.launchWebAuthFlow).toHaveBeenCalledTimes(1);

    // Signing in with the custom client replaces the marker; it refreshes the custom client only.
    await getChromeDriveAuthToken({ interactive: true, customWebAuthClientId: CUSTOM_CLIENT_ID });
    expect(env.localStore[STORAGE_KEYS.webAuthSession]).toMatchObject({
      clientId: CUSTOM_CLIENT_ID,
      isCustomClient: true,
    });
    await env.expireSessionToken();
    await expect(
      getChromeDriveAuthToken({ interactive: false, customWebAuthClientId: CUSTOM_CLIENT_ID }),
    ).resolves.toBe('silent-tok-3');
    expect(
      new URL(env.launchWebAuthFlow.mock.calls[2]![0].url).searchParams.get('client_id'),
    ).toBe(CUSTOM_CLIENT_ID);

    await env.expireSessionToken();
    await expectAuthRequired(builtIn(false));
    expect(env.launchWebAuthFlow).toHaveBeenCalledTimes(3);
  });

  it('refreshes silently on Chrome-branded forks whose getAuthToken falls back, and leaves Google Chrome on getAuthToken', async () => {
    const ego = installChrome({
      brands: EGO_BRANDS,
      getAuthToken: async () => {
        throw new Error('The user turned off browser signin');
      },
    });
    await clearAllCachedChromeAuthTokens();
    await builtIn(true);
    await ego.expireSessionToken();
    await expect(builtIn(false)).resolves.toBe('silent-tok-2');
    expect(ego.getAuthToken).toHaveBeenLastCalledWith({
      interactive: false,
      scopes: [DRIVE_FILE_SCOPE],
    });
    expect(ego.launchWebAuthFlow.mock.calls[1]![0]).toMatchObject({ interactive: false });

    await clearAllCachedChromeAuthTokens();
    vi.unstubAllGlobals();

    const chromeEnv = installChrome({
      brands: CHROME_BRANDS,
      getAuthToken: async () => ({ token: 'chrome-identity-token' }),
    });
    await expect(builtIn(true)).resolves.toBe('chrome-identity-token');
    await expect(builtIn(false)).resolves.toBe('chrome-identity-token');
    expect(chromeEnv.launchWebAuthFlow).not.toHaveBeenCalled();
    expect(chromeEnv.localStore).toEqual({});
  });

  it('recovers a mid-clip 401 with a silent refresh instead of an interactive popup', async () => {
    const env = installChrome({});
    await clearAllCachedChromeAuthTokens();
    await builtIn(true);

    const seenAuth: string[] = [];
    const client = new DriveClient({
      baseUrl: 'http://127.0.0.1:9999',
      fetchImpl: (async (_input: RequestInfo | URL, init?: RequestInit) => {
        const auth = new Headers(init?.headers).get('authorization') ?? '';
        seenAuth.push(auth);
        if (auth === 'Bearer interactive-tok-1') {
          return new Response(JSON.stringify({ error: { message: 'Invalid Credentials' } }), {
            status: 401,
            headers: { 'content-type': 'application/json' },
          });
        }
        return new Response(JSON.stringify({ id: 'root-1', name: 'WebClips' }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }) as typeof fetch,
      tokenProvider: (options) =>
        getChromeDriveAuthToken({ ...options, webAuthClientId: WEB_CLIENT_ID }),
      onUnauthorizedToken: removeCachedChromeAuthToken,
    });

    const folder = await client.ensureRootFolder({
      rootFolderName: 'WebClips',
      rootFolderId: 'root-1',
      interactive: true,
    });

    expect(folder.folderId).toBe('root-1');
    expect(seenAuth[0]).toBe('Bearer interactive-tok-1');
    expect(seenAuth.length).toBeGreaterThan(1);
    expect(new Set(seenAuth.slice(1))).toEqual(new Set(['Bearer silent-tok-2']));
    expect(env.launchWebAuthFlow).toHaveBeenCalledTimes(2);
    expect(env.launchWebAuthFlow.mock.calls[1]![0]).toMatchObject({ interactive: false });
  });
});

describe('launchWebAuthFlow sign-out and client-switch races', () => {
  function deferred() {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    return { gate, release };
  }

  it('does not reinstall a cooldown from a silent failure that finishes after sign-out and reconnect', async () => {
    const held = deferred();
    let silentCalls = 0;
    let seq = 0;
    const env = installChrome({
      respond: async (details, url) => {
        seq += 1;
        if (details.interactive) {
          return tokenRedirect(url, `interactive-tok-${seq}`);
        }
        silentCalls += 1;
        if (silentCalls === 1) {
          await held.gate;
          return errorRedirect(url, 'login_required');
        }
        return tokenRedirect(url, `silent-tok-${seq}`);
      },
    });
    await clearAllCachedChromeAuthTokens();
    await builtIn(true);
    await env.expireSessionToken();

    const stale = builtIn(false);
    await vi.waitFor(() => expect(env.launchWebAuthFlow).toHaveBeenCalledTimes(2));
    await clearAllCachedChromeAuthTokens();
    await expect(builtIn(true)).resolves.toBe('interactive-tok-3');
    held.release();
    await expectAuthRequired(stale);

    await env.expireSessionToken();
    await expect(builtIn(false)).resolves.toBe('silent-tok-4');
  });

  it('does not retry without options for an unrelated unexpected-property error', async () => {
    const env = installChrome({
      respond: async (details, url) => {
        if (details.interactive) {
          return tokenRedirect(url, 'interactive-tok');
        }
        throw new Error(
          "Error in invocation of identity.launchWebAuthFlow: Unexpected property: 'somethingElse'.",
        );
      },
    });
    await clearAllCachedChromeAuthTokens();
    await builtIn(true);
    await env.expireSessionToken();

    await expectAuthRequired(builtIn(false));
    expect(env.launchWebAuthFlow).toHaveBeenCalledTimes(2);
  });

  it('does not retry when Chromium 158 rejects with a runtime hint naming the non-interactive options', async () => {
    const env = installChrome({
      respond: async (details, url) => {
        if (details.interactive) {
          return tokenRedirect(url, 'interactive-tok');
        }
        throw new Error(
          'User interaction required. Try setting `abortOnLoadForNonInteractive` and `timeoutMsForNonInteractive` if multiple navigations are required, or if code is used for redirects in the authorization page after it\'s loaded.',
        );
      },
    });
    await clearAllCachedChromeAuthTokens();
    await builtIn(true);
    await env.expireSessionToken();

    await expectAuthRequired(builtIn(false));
    // One interactive sign-in plus exactly one silent attempt: no option-less retry.
    expect(env.launchWebAuthFlow).toHaveBeenCalledTimes(2);
    expect(env.launchWebAuthFlow.mock.calls[1]![0]).toMatchObject({
      interactive: false,
      abortOnLoadForNonInteractive: false,
      timeoutMsForNonInteractive: 4000,
    });
  });

  it('retries once without options when the runtime rejects timeoutMsForNonInteractive by schema', async () => {
    const env = installChrome({
      respond: async (details, url) => {
        if (details.interactive) {
          return tokenRedirect(url, 'interactive-tok');
        }
        if ('timeoutMsForNonInteractive' in details) {
          throw new TypeError(
            "Error in invocation of identity.launchWebAuthFlow(identity.WebAuthFlowDetails details, function callback): Error at parameter 'details': Unexpected property: 'timeoutMsForNonInteractive'.",
          );
        }
        return tokenRedirect(url, 'legacy-silent-tok');
      },
    });
    await clearAllCachedChromeAuthTokens();
    await builtIn(true);
    await env.expireSessionToken();

    await expect(builtIn(false)).resolves.toBe('legacy-silent-tok');
    expect(env.launchWebAuthFlow).toHaveBeenCalledTimes(3);
  });

  it('cancels an interactive popup fallback when sign-out happens during the silent attempt', async () => {
    const held = deferred();
    let seq = 0;
    const env = installChrome({
      respond: async (details, url) => {
        seq += 1;
        if (details.interactive) {
          return tokenRedirect(url, `interactive-tok-${seq}`);
        }
        await held.gate;
        return errorRedirect(url, 'login_required');
      },
    });
    await clearAllCachedChromeAuthTokens();
    await builtIn(true);
    await env.expireSessionToken();

    const pending = builtIn(true);
    await vi.waitFor(() => expect(env.launchWebAuthFlow).toHaveBeenCalledTimes(2));
    await clearAllCachedChromeAuthTokens();
    held.release();

    await expectAuthRequired(pending);
    expect(env.launchWebAuthFlow).toHaveBeenCalledTimes(2);
    expect(env.sessionStore[STORAGE_KEYS.webAuthToken]).toBeUndefined();
    expect(env.localStore[STORAGE_KEYS.webAuthSession]).toBeUndefined();
  });

  it('discards an interactive popup that completes after sign-out', async () => {
    const held = deferred();
    const env = installChrome({
      respond: async (details, url) => {
        await held.gate;
        return tokenRedirect(url, details.interactive ? 'late-popup-tok' : 'silent-tok');
      },
    });
    await clearAllCachedChromeAuthTokens();

    const pending = builtIn(true);
    await vi.waitFor(() => expect(env.launchWebAuthFlow).toHaveBeenCalledTimes(1));
    await clearAllCachedChromeAuthTokens();
    held.release();

    await expectAuthRequired(pending);
    expect(env.sessionStore[STORAGE_KEYS.webAuthToken]).toBeUndefined();
    expect(env.localStore[STORAGE_KEYS.webAuthSession]).toBeUndefined();
    await expectAuthRequired(builtIn(false));
  });
});
