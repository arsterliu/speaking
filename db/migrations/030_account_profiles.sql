-- Additive upgrade: keep membership IDs and existing learning evidence intact.
ALTER TABLE speaking.tenants ADD COLUMN owner_phone text NOT NULL DEFAULT '';
ALTER TABLE speaking.student_profiles ADD COLUMN nickname text NOT NULL DEFAULT '' CHECK(length(nickname)<=40);
CREATE TABLE speaking.teacher_profiles (
 tenant_id uuid NOT NULL, membership_id uuid NOT NULL, phone text NOT NULL DEFAULT '',
 display_name text NOT NULL DEFAULT '' CHECK(length(display_name)<=80), employee_number text,
 bio text NOT NULL DEFAULT '' CHECK(length(bio)<=300),
 PRIMARY KEY(tenant_id,membership_id), UNIQUE(tenant_id,employee_number),
 FOREIGN KEY(tenant_id,membership_id) REFERENCES speaking.memberships(tenant_id,id),
 CHECK(phone='' OR phone ~ '^1[3-9][0-9]{9}$')
);
CREATE UNIQUE INDEX teacher_phone_unique ON speaking.teacher_profiles(tenant_id,phone) WHERE phone<>'';
CREATE TABLE speaking.account_contacts (
 user_id uuid PRIMARY KEY REFERENCES speaking.accounts(id), phone text UNIQUE,
 must_change_password boolean NOT NULL DEFAULT false,
 CHECK(phone IS NULL OR phone ~ '^1[3-9][0-9]{9}$')
);
CREATE TABLE speaking.student_family_requests (
 id uuid PRIMARY KEY, tenant_id uuid NOT NULL, student_membership_id uuid NOT NULL,
 token_hash text NOT NULL UNIQUE, status text NOT NULL DEFAULT 'invited'
 CHECK(status IN ('invited','pending','review','accepted','revoked','rejected')),
 guardian_user_id uuid REFERENCES speaking.accounts(id), guardian_name text, guardian_phone text,
 confirmed_at timestamptz, reviewed_by uuid REFERENCES speaking.accounts(id), reviewed_at timestamptz,
 verification_reference text, link_id uuid, created_at timestamptz NOT NULL, expires_at timestamptz NOT NULL,
 FOREIGN KEY(tenant_id,student_membership_id) REFERENCES speaking.student_profiles(tenant_id,membership_id),
 FOREIGN KEY(tenant_id,link_id) REFERENCES speaking.guardian_links(tenant_id,id),
 CHECK(expires_at>created_at)
);
CREATE UNIQUE INDEX student_family_open_request ON speaking.student_family_requests(tenant_id,student_membership_id)
 WHERE status IN ('invited','pending','review');
ALTER TABLE speaking.learning_tasks ADD COLUMN note text NOT NULL DEFAULT '' CHECK(length(note)<=300);
ALTER TABLE speaking.task_recipients ADD COLUMN active boolean NOT NULL DEFAULT true;
-- Retire old shared-device credentials without deleting historical learning rows.
UPDATE speaking.student_stations SET status='revoked' WHERE status='active';
