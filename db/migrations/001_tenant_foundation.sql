CREATE TABLE speaking.accounts (
    id uuid PRIMARY KEY,
    auth_issuer text NOT NULL CHECK (length(auth_issuer) BETWEEN 1 AND 500),
    auth_subject text NOT NULL CHECK (length(auth_subject) BETWEEN 1 AND 255),
    status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'disabled')),
    created_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE (auth_issuer, auth_subject)
);

CREATE TABLE speaking.platform_roles (
    user_id uuid NOT NULL REFERENCES speaking.accounts(id),
    role text NOT NULL CHECK (role = 'platform_admin'),
    PRIMARY KEY (user_id, role)
);

CREATE TABLE speaking.platform_initialization (
    singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
    admin_user_id uuid NOT NULL REFERENCES speaking.accounts(id),
    initialized_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE speaking.tenants (
    id uuid PRIMARY KEY,
    slug text NOT NULL UNIQUE CHECK (slug ~ '^[a-z][a-z0-9-]{2,47}$'),
    name text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 80),
    status text NOT NULL CHECK (status IN ('trial', 'active', 'suspended', 'closed')),
    service_until timestamptz,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    CHECK (status <> 'trial' OR service_until IS NOT NULL)
);

CREATE TABLE speaking.memberships (
    id uuid PRIMARY KEY,
    tenant_id uuid NOT NULL REFERENCES speaking.tenants(id),
    user_id uuid NOT NULL REFERENCES speaking.accounts(id),
    display_name text NOT NULL CHECK (length(btrim(display_name)) BETWEEN 1 AND 80),
    status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'suspended', 'removed')),
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE (tenant_id, user_id),
    UNIQUE (tenant_id, id)
);
CREATE INDEX memberships_by_user ON speaking.memberships(user_id);

CREATE TABLE speaking.membership_roles (
    tenant_id uuid NOT NULL,
    membership_id uuid NOT NULL,
    role text NOT NULL CHECK (role IN ('org_owner', 'org_admin', 'teacher', 'student')),
    PRIMARY KEY (tenant_id, membership_id, role),
    FOREIGN KEY (tenant_id, membership_id) REFERENCES speaking.memberships(tenant_id, id)
);
CREATE UNIQUE INDEX one_owner_per_tenant ON speaking.membership_roles(tenant_id) WHERE role = 'org_owner';

CREATE TABLE speaking.audit_events (
    id uuid PRIMARY KEY,
    tenant_id uuid REFERENCES speaking.tenants(id),
    actor_id uuid NOT NULL REFERENCES speaking.accounts(id),
    action text NOT NULL CHECK (length(action) BETWEEN 1 AND 80),
    target_id uuid NOT NULL,
    details jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(details) = 'object'),
    created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX audit_events_by_tenant ON speaking.audit_events(tenant_id, created_at, id);
