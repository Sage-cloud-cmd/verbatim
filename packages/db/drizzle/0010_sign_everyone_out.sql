-- Hand-written, and data only: every web session ends once, so everyone signs in again.
--
-- Sign-in now turns away a password that is too easy to guess (apps/api `auth-gate.ts`), and
-- sign-in is the only moment the server holds a password to judge: stored, it is a hash. A browser
-- signed in before that check existed would go on unjudged for as long as it is used, since a
-- session is renewed by use. Ending the sessions puts every account through the check.
--
-- Only `session` rows go. Accounts and their passwords, MCP and extension tokens
-- (`access_tokens`), upload links, videos and everything else are not touched.
DELETE FROM `session`;
