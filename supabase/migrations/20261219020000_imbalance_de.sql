-- Live DE imbalance price estimate (TSOs' AEP-Schätzer from netztransparenz.de) per quarter-hour,
-- collected by check-alerts every 5 minutes.
create table imbalance_de (
  t timestamptz primary key,
  p numeric not null
);
alter table imbalance_de enable row level security;
