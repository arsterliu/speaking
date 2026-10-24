-- Guardian access is an explicit relationship, not an institution-wide role.
-- No memberships, learning sessions or recording authorizations are created here.
CREATE TABLE speaking.guardian_links (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL,
  student_membership_id uuid NOT NULL,
  target_username text NOT NULL CHECK (target_username ~ '^[a-z][a-z0-9_]{3,31}$'),
  guardian_user_id uuid REFERENCES speaking.accounts(id),
  scopes text[] NOT NULL CHECK (cardinality(scopes) BETWEEN 1 AND 2
    AND scopes <@ ARRAY['learning_summary','recording_authorization']::text[]
    AND array_position(scopes,NULL) IS NULL),
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','active','revoked','expired')),
  token_hash text NOT NULL UNIQUE CHECK (token_hash ~ '^[a-f0-9]{64}$'),
  verification_reference text NOT NULL CHECK (length(btrim(verification_reference)) BETWEEN 1 AND 160),
  verified_by uuid NOT NULL REFERENCES speaking.accounts(id),
  created_at timestamptz NOT NULL,
  expires_at timestamptz NOT NULL,
  accepted_at timestamptz,
  revoked_by uuid REFERENCES speaking.accounts(id),
  revoked_at timestamptz,
  revoke_reason text CHECK (revoke_reason IN ('institution_request','guardian_request')),
  UNIQUE (tenant_id,id),
  FOREIGN KEY (tenant_id,student_membership_id) REFERENCES speaking.student_profiles(tenant_id,membership_id),
  CHECK (expires_at > created_at),
  CHECK ((guardian_user_id IS NULL) = (accepted_at IS NULL)),
  CHECK (status <> 'active' OR guardian_user_id IS NOT NULL),
  CHECK (status NOT IN ('pending','expired') OR guardian_user_id IS NULL),
  CHECK (cardinality(scopes)=1 OR scopes[1]<>scopes[2]),
  CHECK ((status = 'revoked' AND revoked_by IS NOT NULL AND revoked_at IS NOT NULL AND revoke_reason IS NOT NULL)
    OR (status <> 'revoked' AND revoked_by IS NULL AND revoked_at IS NULL AND revoke_reason IS NULL))
);
CREATE UNIQUE INDEX guardian_live_invitation ON speaking.guardian_links(tenant_id,student_membership_id,target_username)
  WHERE status IN ('pending','active');
CREATE UNIQUE INDEX guardian_active_relationship ON speaking.guardian_links(tenant_id,student_membership_id,guardian_user_id)
  WHERE status = 'active';
CREATE INDEX guardian_links_by_account ON speaking.guardian_links(guardian_user_id,tenant_id) WHERE status='active';
