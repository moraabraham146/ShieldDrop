import crypto from 'crypto';

const MCP_BASE_URL = process.env.DROPI_MCP_URL || 'https://mcp.dropi.co/mcp';
const MCP_ORIGIN = new URL(MCP_BASE_URL).origin;
const REDIRECT_URI = process.env.OAUTH_REDIRECT_URI || 'http://localhost:3000/auth/callback';

let oauthSession = {
  access_token: null,
  refresh_token: null,
  expires_at: null,
  client_id: null,
  connected_at: null
};

let pendingAuth = {
  code_verifier: null,
  state: null,
  token_endpoint: null,
  client_id: null
};

function base64UrlEncode(buffer) {
  return buffer
    .toString('base64')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');
}

async function discoverOAuthMetadata() {
  const wellKnownUrls = [
    `${MCP_ORIGIN}/.well-known/oauth-authorization-server`,
    `https://oauth.dropi.co/.well-known/oauth-authorization-server`
  ];

  for (const url of wellKnownUrls) {
    try {
      const res = await fetch(url);
      if (res.ok) {
        return await res.json();
      }
    } catch {
      // Siguiente endpoint
    }
  }

  return {
    authorization_endpoint: 'https://oauth.dropi.co/oauth/authorize',
    token_endpoint: 'https://oauth.dropi.co/oauth/token',
    registration_endpoint: 'https://oauth.dropi.co/oauth/register'
  };
}

async function registerDynamicClient(registrationEndpoint) {
  if (!registrationEndpoint) {
    return 'shielddrop-mcp-client';
  }
  try {
    const res = await fetch(registrationEndpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        client_name: 'ShieldDrop',
        redirect_uris: [REDIRECT_URI],
        grant_types: ['authorization_code', 'refresh_token'],
        response_types: ['code'],
        token_endpoint_auth_method: 'none'
      })
    });
    if (res.ok) {
      const data = await res.json();
      if (data.client_id) return data.client_id;
    }
  } catch (err) {
    console.warn('[OAuth DCR Info]: Usando client_id público MCP:', err.message);
  }
  return 'shielddrop-mcp-client';
}

export async function buildDropiAuthorizationUrl() {
  const metadata = await discoverOAuthMetadata();
  const clientId = await registerDynamicClient(metadata.registration_endpoint);

  const codeVerifier = base64UrlEncode(crypto.randomBytes(32));
  const codeChallenge = base64UrlEncode(
    crypto.createHash('sha256').update(codeVerifier).digest()
  );
  const state = base64UrlEncode(crypto.randomBytes(16));

  pendingAuth = {
    code_verifier: codeVerifier,
    state,
    token_endpoint: metadata.token_endpoint,
    client_id: clientId
  };

  const authUrl = new URL(metadata.authorization_endpoint);
  authUrl.searchParams.set('response_type', 'code');
  authUrl.searchParams.set('client_id', clientId);
  authUrl.searchParams.set('redirect_uri', REDIRECT_URI);
  authUrl.searchParams.set('code_challenge', codeChallenge);
  authUrl.searchParams.set('code_challenge_method', 'S256');
  authUrl.searchParams.set('state', state);

  return authUrl.toString();
}

export async function exchangeCodeForToken(code, returnedState) {
  if (!pendingAuth.code_verifier || returnedState !== pendingAuth.state) {
    throw new Error('Estado OAuth inválido o expirado. Reinicia la conexión con Dropi.');
  }

  const body = new URLSearchParams({
    grant_type: 'authorization_code',
    code,
    redirect_uri: REDIRECT_URI,
    client_id: pendingAuth.client_id,
    code_verifier: pendingAuth.code_verifier
  });

  const res = await fetch(pendingAuth.token_endpoint, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: body.toString()
  });

  if (!res.ok) {
    const errText = await res.text();
    throw new Error(`Dropi OAuth rechazó el intercambio de token (${res.status}): ${errText}`);
  }

  const tokenData = await res.json();
  oauthSession = {
    access_token: tokenData.access_token,
    refresh_token: tokenData.refresh_token || null,
    expires_at: tokenData.expires_in ? Date.now() + tokenData.expires_in * 1000 : null,
    client_id: pendingAuth.client_id,
    connected_at: new Date().toISOString()
  };

  pendingAuth = { code_verifier: null, state: null, token_endpoint: null, client_id: null };
  return oauthSession;
}

export function setManualBearerToken(token) {
  if (!token || token.trim().length < 10) {
    throw new Error('Token OAuth inválido.');
  }
  oauthSession = {
    access_token: token.trim(),
    refresh_token: null,
    expires_at: null,
    client_id: 'vscode-mcp-session',
    connected_at: new Date().toISOString()
  };
  return oauthSession;
}

export function getActiveSession() {
  return oauthSession;
}

export function clearSession() {
  oauthSession = {
    access_token: null,
    refresh_token: null,
    expires_at: null,
    client_id: null,
    connected_at: null
  };
}
