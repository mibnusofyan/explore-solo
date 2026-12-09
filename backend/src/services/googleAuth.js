import { CodeChallengeMethod, OAuth2Client } from 'google-auth-library'
import { config } from '../config/index.js'
import { email } from '../utils/schemas.js'

const client = new OAuth2Client({
  clientId: config.google.clientId,
  clientSecret: config.google.clientSecret,
  redirectUri: `${config.appUrl}/api/auth/google/callback`,
})

export async function googleAuthorizationUrl({ state, nonce }) {
  const { codeVerifier, codeChallenge } = await client.generateCodeVerifierAsync()
  const url = client.generateAuthUrl({
    scope: ['openid', 'email', 'profile'],
    state,
    nonce,
    prompt: 'select_account',
    code_challenge_method: CodeChallengeMethod.S256,
    code_challenge: codeChallenge,
  })
  return { url, codeVerifier }
}

export async function googleIdentity(code, { codeVerifier, nonce }) {
  const { tokens } = await client.getToken({ code, codeVerifier })
  if (!tokens.id_token) return null
  const ticket = await client.verifyIdToken({ idToken: tokens.id_token, audience: config.google.clientId })
  const claims = ticket.getPayload()
  if (!claims || claims.nonce !== nonce || claims.email_verified !== true ||
      typeof claims.sub !== 'string' || !/^[\x21-\x7e]{1,255}$/.test(claims.sub)) return null

  const address = email.safeParse(claims.email)
  if (!address.success) return null
  return {
    subject: claims.sub,
    email: address.data,
    name: Array.from(claims.name?.trim() || address.data.split('@')[0]).slice(0, 120).join(''),
    verified: address.data.endsWith('@gmail.com') || Boolean(claims.hd),
  }
}
