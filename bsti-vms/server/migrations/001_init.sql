create extension if not exists pg_trgm;

create table departments (
  id serial primary key,
  name text not null,
  active boolean not null default true
);
create unique index departments_name on departments (lower(name));

create table files (
  id uuid primary key default gen_random_uuid(),
  owner_id int,
  kind text not null check (kind in ('photo','proof','document','branding')),
  name text not null,
  mime text not null,
  size int not null,
  created_at timestamptz not null default now()
);

create sequence volunteer_code_seq;
create table users (
  id serial primary key,
  volunteer_code text not null unique default 'BSTI-' || lpad(nextval('volunteer_code_seq')::text, 5, '0'),
  role text not null default 'volunteer' check (role in ('volunteer','coordinator','admin')),
  status text not null default 'pending' check (status in ('pending','active','inactive','alumni')),
  name text not null,
  email text not null,
  mobile text,
  dob date,
  gender text,
  pronouns text,
  occupation text,
  city text,
  department_id int references departments,
  position text not null default 'Volunteer',
  joined_on date not null default current_date,
  emergency_name text,
  emergency_phone text,
  skills text,
  availability text,
  photo_file uuid references files on delete set null,
  password_hash text,
  wants_news boolean not null default true,
  consent_at timestamptz,
  last_login timestamptz,
  erased_at timestamptz,
  created_at timestamptz not null default now(),
  check (role <> 'coordinator' or department_id is not null)
);
alter table files add foreign key (owner_id) references users on delete set null;
create unique index users_email on users (lower(email));
create index users_department on users (department_id);
create index users_name_trgm on users using gin (name gin_trgm_ops);

create table sessions (
  token_hash text primary key,
  user_id int not null references users on delete cascade,
  expires_at timestamptz not null
);
create index sessions_user on sessions (user_id);

create table password_tokens (
  token_hash text primary key,
  user_id int not null references users on delete cascade,
  expires_at timestamptz not null
);

create table inactivity_periods (
  id serial primary key,
  user_id int not null references users on delete cascade,
  starts_on date not null,
  ends_on date not null,
  reason text,
  created_by int references users,
  created_at timestamptz not null default now(),
  check (ends_on >= starts_on)
);
create index inactivity_user on inactivity_periods (user_id);

create table hour_entries (
  id serial primary key,
  user_id int not null references users,
  department_id int not null references departments,
  kind text not null default 'volunteering' check (kind in ('volunteering','coordination')),
  worked_on date not null,
  activity text not null,
  hours numeric(4,2) not null check (hours > 0 and hours <= 24),
  description text,
  proof_file uuid references files on delete set null,
  status text not null default 'pending' check (status in ('pending','approved','rejected','revision')),
  review_note text,
  reviewed_by int references users,
  reviewed_at timestamptz,
  import_key text unique,
  created_at timestamptz not null default now(),
  check (status not in ('rejected','revision') or review_note is not null)
);
create index hours_user on hour_entries (user_id, status, worked_on);
create index hours_department on hour_entries (department_id, status, worked_on);
create index hours_date on hour_entries (worked_on) where status = 'approved';

create table meetings (
  id serial primary key,
  type text not null check (type in ('monthly','quarterly','departmental','event')),
  title text not null,
  department_id int references departments,
  starts_at timestamptz not null,
  ends_at timestamptz not null,
  location text,
  agenda text,
  minutes text,
  recording_url text,
  sequence int not null default 0,
  cancelled_at timestamptz,
  created_by int references users,
  created_at timestamptz not null default now(),
  check (ends_at > starts_at),
  check ((type = 'departmental') = (department_id is not null))
);
create index meetings_start on meetings (starts_at);

create table meeting_people (
  meeting_id int not null references meetings on delete cascade,
  user_id int not null references users on delete cascade,
  rsvp text check (rsvp in ('yes','no','maybe')),
  attended boolean,
  primary key (meeting_id, user_id)
);
create index meeting_people_user on meeting_people (user_id);

create table certificate_templates (
  type text primary key,
  title text not null,
  body text not null
);

create sequence certificate_seq;
create table certificates (
  id serial primary key,
  number text not null unique default
    'BSTI-C-' || to_char(current_date, 'YYYY') || '-' || lpad(nextval('certificate_seq')::text, 5, '0'),
  verify_code text not null unique,
  user_id int not null references users,
  type text not null references certificate_templates,
  recipient text not null,
  title text not null,
  body text not null,
  hours numeric(8,2),
  milestone int,
  meeting_id int references meetings,
  issued_on date not null default current_date,
  issued_by int references users,
  revoked_at timestamptz,
  revoke_reason text,
  unique (user_id, milestone),
  unique (user_id, meeting_id)
);

create table nominations (
  id serial primary key,
  user_id int not null references users,
  type text not null references certificate_templates,
  reason text,
  nominated_by int references users,
  status text not null default 'pending' check (status in ('pending','approved','declined')),
  decided_by int references users,
  decided_at timestamptz,
  created_at timestamptz not null default now()
);

create table documents (
  id serial primary key,
  title text not null,
  category text not null,
  file_id uuid not null references files,
  uploaded_by int references users,
  created_at timestamptz not null default now()
);

create table email_templates (
  key text primary key,
  description text not null,
  subject text not null,
  body text not null
);

create table email_outbox (
  id serial primary key,
  user_id int references users on delete set null,
  recipient text not null,
  template text,
  subject text not null,
  body text not null,
  certificate_id int references certificates,
  calendar jsonb,
  dedupe_key text unique,
  status text not null default 'queued' check (status in ('queued','sending','sent','failed','expired')),
  attempts int not null default 0,
  last_error text,
  next_attempt_at timestamptz not null default now(),
  created_at timestamptz not null default now(),
  sent_at timestamptz
);
create index outbox_due on email_outbox (next_attempt_at) where status in ('queued','sending');

create table audit_logs (
  id bigserial primary key,
  at timestamptz not null default now(),
  actor_id int references users,
  action text not null,
  entity text not null,
  entity_id text,
  detail jsonb not null default '{}'
);
create index audit_at on audit_logs (at desc);

create table settings (key text primary key, value jsonb not null);

-- Someone on a declared break shows as inactive for exactly that period; no job
-- has to flip their status back afterwards.
create view people as
select u.id, u.volunteer_code, u.role, u.name, u.email, u.mobile, u.dob, u.gender, u.pronouns,
       u.occupation, u.city, u.department_id, d.name as department, u.position, u.joined_on,
       u.emergency_name, u.emergency_phone, u.skills, u.availability, u.photo_file,
       u.wants_news, u.last_login, u.created_at, u.status as set_status,
       case when u.status = 'active' and exists (
              select 1 from inactivity_periods i
              where i.user_id = u.id and current_date between i.starts_on and i.ends_on)
            then 'inactive' else u.status end as status
from users u left join departments d on d.id = u.department_id
where u.erased_at is null;

insert into settings values
  ('org_name', '"Bachpan Save The Innocence"'),
  ('milestones', '[100, 250, 500]'),
  ('quiet_after_days', '60'),
  ('signatory_name', '""'),
  ('signatory_title', '""'),
  ('signature_file', 'null'),
  ('seal_file', 'null'),
  ('logo_file', 'null');

insert into certificate_templates values
  ('hours', 'Certificate of Volunteer Service', 'has completed {{milestone}} hours of volunteer service with {{org}}, contributing time and care to our work for children.'),
  ('appreciation', 'Certificate of Appreciation', 'is recognised with gratitude by {{org}}. {{reason}}'),
  ('coordinator', 'Certificate of Recognition', 'is recognised for taking on the responsibility of Coordinator, {{department}}, at {{org}}. {{reason}}'),
  ('event', 'Certificate of Participation', 'took part in {{event}}, organised by {{org}}.'),
  ('training', 'Certificate of Training Completion', 'has successfully completed training with {{org}}. {{reason}}'),
  ('custom', 'Certificate', '{{reason}}');

insert into email_templates values
  ('welcome', 'Sent when someone is approved or added', 'Welcome to {{org}}', E'Dear {{name}},\n\nWelcome to the team! Your volunteer ID is {{code}}.\n\nChoose a password to open your account:\n{{link}}\n\nThe link works for 7 days. After that, use "Forgot password" on the sign-in page.\n\nWarm regards,\n{{org}}'),
  ('password_reset', 'Sent when someone asks to reset their password', 'Reset your password', E'Dear {{name}},\n\nUse this link to choose a new password:\n{{link}}\n\nIt works for 1 hour. If you did not ask for this, you can ignore this email.'),
  ('hours_approved', 'Sent when hours are approved', 'Your {{hours}} hours were approved', E'Dear {{name}},\n\nYour {{hours}} hours for "{{activity}}" on {{date}} have been approved. Thank you!\n\nSee your total: {{link}}'),
  ('hours_rejected', 'Sent when hours are rejected', 'Your hours for {{date}} were not approved', E'Dear {{name}},\n\nYour {{hours}} hours for "{{activity}}" on {{date}} were not approved.\n\nReason: {{reason}}\n\nIf you think this is a mistake, please speak to your coordinator.'),
  ('hours_revision', 'Sent when a coordinator asks for changes', 'Please update your hours for {{date}}', E'Dear {{name}},\n\nYour coordinator has asked for a change to your {{hours}} hours for "{{activity}}" on {{date}}.\n\nWhat to change: {{reason}}\n\nUpdate it here: {{link}}'),
  ('certificate', 'Sent with each new certificate', 'Your certificate from {{org}}', E'Dear {{name}},\n\nCongratulations! Your "{{title}}" is attached.\n\nYou can also download it any time: {{link}}'),
  ('role_change', 'Sent when someone moves to a new position', 'Congratulations on your new role', E'Dear {{name}},\n\nYou are now {{position}} at {{org}}. Thank you for everything you have done to get here.'),
  ('meeting_invite', 'Sent with the calendar invite', 'Invitation: {{title}}, {{when}}', E'Dear {{name}},\n\nYou are invited to {{title}}.\n\nWhen: {{when}}\nWhere: {{where}}\n\n{{agenda}}\n\nLet us know if you are coming: {{link}}'),
  ('meeting_reminder', 'Sent 3 days and 1 day before', 'Reminder: {{title}}, {{when}}', E'Dear {{name}},\n\nA reminder that {{title}} is coming up.\n\nWhen: {{when}}\nWhere: {{where}}\n\nDetails and RSVP: {{link}}'),
  ('meeting_cancelled', 'Sent when a meeting is cancelled', 'Cancelled: {{title}}, {{when}}', E'Dear {{name}},\n\n{{title}} on {{when}} has been cancelled.'),
  ('birthday', 'Sent on birthdays', 'Happy birthday, {{name}}!', E'Dear {{name}},\n\nHappy birthday from all of us at {{org}}! We are glad you are part of the team.'),
  ('inactivity_start', 'Sent when a break starts', 'Your break has started', E'Dear {{name}},\n\nYour break runs from {{from}} to {{to}}. You will not get meeting invitations during this time.\n\nCome back early or change the dates here: {{link}}'),
  ('inactivity_end', 'Sent when a break ends', 'Welcome back, {{name}}', E'Dear {{name}},\n\nYour break has ended and you are active again. We are happy to have you back!\n\n{{link}}'),
  ('exit', 'Sent when someone becomes an alumnus', 'Thank you from {{org}}', E'Dear {{name}},\n\nThank you for the {{hours}} hours you gave to {{org}}. You can still sign in to download your certificates.\n\nWe wish you the very best.'),
  ('newsletter', 'Sent when a newsletter is added to the library', 'New newsletter: {{title}}', E'Dear {{name}},\n\n"{{title}}" is now in the library.\n\nRead it here: {{link}}'),
  ('approvals_digest', 'Sent to coordinators on Mondays if hours are waiting', '{{count}} hour entries are waiting for you', E'Dear {{name}},\n\n{{count}} hour entries in {{department}} are waiting for review. The oldest was submitted {{oldest}} days ago.\n\nReview them here: {{link}}');
