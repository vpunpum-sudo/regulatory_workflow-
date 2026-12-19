-- People the administrator allowed but who have not signed in yet get a user row now, so teams and roles
-- can be set in advance and team notifications reach them. The placeholder subject "pending:<email>" is
-- replaced by the IdP's subject at their first sign-in.
INSERT INTO iam.users (subject, username, email)
SELECT 'pending:' || a.email, a.email, a.email FROM iam.allowed_users a
 WHERE NOT EXISTS (SELECT 1 FROM iam.users u WHERE lower(u.email) = a.email)
ON CONFLICT (subject) DO NOTHING;
