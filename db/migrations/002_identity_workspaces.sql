-- Better Auth 1.7.7 PostgreSQL schema, generated from account-auth.mjs.
create schema if not exists "speaking";

create table "speaking"."auth_users" ("id" text not null primary key, "name" text not null, "email" text not null unique, "emailVerified" boolean not null, "image" text, "createdAt" timestamptz default CURRENT_TIMESTAMP not null, "updatedAt" timestamptz default CURRENT_TIMESTAMP not null, "username" text unique, "displayUsername" text);

create table "speaking"."auth_sessions" ("id" text not null primary key, "expiresAt" timestamptz not null, "token" text not null unique, "createdAt" timestamptz default CURRENT_TIMESTAMP not null, "updatedAt" timestamptz not null, "ipAddress" text, "userAgent" text, "userId" text not null references "speaking"."auth_users" ("id") on delete cascade);

create table "speaking"."auth_credentials" ("id" text not null primary key, "accountId" text not null, "providerId" text not null, "userId" text not null references "speaking"."auth_users" ("id") on delete cascade, "accessToken" text, "refreshToken" text, "idToken" text, "accessTokenExpiresAt" timestamptz, "refreshTokenExpiresAt" timestamptz, "scope" text, "password" text, "createdAt" timestamptz default CURRENT_TIMESTAMP not null, "updatedAt" timestamptz not null);

create table "speaking"."auth_verifications" ("id" text not null primary key, "identifier" text not null, "value" text not null, "expiresAt" timestamptz not null, "createdAt" timestamptz default CURRENT_TIMESTAMP not null, "updatedAt" timestamptz default CURRENT_TIMESTAMP not null);

create table "speaking"."auth_rate_limits" ("id" text not null primary key, "key" text not null unique, "count" integer not null, "lastRequest" bigint not null);

create index "auth_sessions_userId_idx" on "speaking"."auth_sessions" ("userId");

create index "auth_credentials_userId_idx" on "speaking"."auth_credentials" ("userId");

create index "auth_verifications_identifier_idx" on "speaking"."auth_verifications" ("identifier");

CREATE TABLE speaking.invitations (
  id uuid PRIMARY KEY,
  kind text NOT NULL CHECK (kind IN ('owner', 'member')),
  tenant_id uuid REFERENCES speaking.tenants(id),
  tenant_input jsonb,
  issuer_id uuid NOT NULL REFERENCES speaking.accounts(id),
  target_username text NOT NULL CHECK (target_username ~ '^[a-z][a-z0-9_]{3,31}$'),
  display_name text NOT NULL,
  roles text[] NOT NULL,
  token_hash text NOT NULL UNIQUE,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'accepted', 'revoked')),
  expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  accepted_by uuid REFERENCES speaking.accounts(id),
  accepted_at timestamptz,
  CHECK ((kind = 'owner' AND tenant_input IS NOT NULL AND roles = ARRAY['org_owner']::text[])
    OR (kind = 'member' AND tenant_id IS NOT NULL AND tenant_input IS NULL
      AND cardinality(roles) > 0 AND roles <@ ARRAY['org_admin','teacher','student']::text[]
      AND (NOT roles @> ARRAY['student']::text[] OR cardinality(roles) = 1)))
);
CREATE UNIQUE INDEX pending_institution_slug ON speaking.invitations ((tenant_input->>'slug')) WHERE kind = 'owner' AND status = 'pending';
CREATE UNIQUE INDEX pending_member_invitation ON speaking.invitations (tenant_id, target_username) WHERE kind = 'member' AND status = 'pending';
CREATE INDEX invitations_tenant ON speaking.invitations (tenant_id, created_at);

CREATE TABLE speaking.workspace_sessions (
  auth_session_id text PRIMARY KEY REFERENCES speaking.auth_sessions(id) ON DELETE CASCADE,
  selected_tenant_id uuid NOT NULL REFERENCES speaking.tenants(id)
);
CREATE TABLE speaking.portal_rate_limits (
  key text PRIMARY KEY,
  window_start timestamptz NOT NULL,
  count integer NOT NULL
);

