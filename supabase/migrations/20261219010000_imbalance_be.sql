-- Live BE imbalance per quarter-hour, collected by check-alerts from Elia (ods162) every 5 minutes,
-- so the prices function reads our own table instead of calling Elia on every request.
create table imbalance_be (
  t timestamptz primary key,
  p numeric not null
);
alter table imbalance_be enable row level security;
