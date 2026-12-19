-- Germany (DE-LU) as a zone, a day-ahead cache (ENTSO-E takes ~10 s per call), and imbalance alerts
-- for every quarter-hour past a threshold (imb_notified_t = last quarter-hour notified).
alter table alerts drop constraint alerts_zone_check;
alter table alerts add constraint alerts_zone_check check (zone in ('BE', 'NL', 'DE'));
alter table alerts add column imb_notified_t timestamptz;

-- Full published days only, so a cached day never changes.
create table day_ahead (
  zone text not null,
  day date not null,
  points jsonb not null,
  primary key (zone, day)
);
alter table day_ahead enable row level security;
