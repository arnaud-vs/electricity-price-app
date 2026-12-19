# App Review Information

Paste the block below into the **Notes** field on the version page in App Store
Connect (limit 4000 characters). Leave **Sign-in required** unticked: the app has
no accounts.

---

```
NO ACCOUNT NEEDED

Power Prices has no accounts and no login. Everything works for a single user
right after install.

WHAT THE APP DOES

It shows today's electricity prices for Belgium, the Netherlands and Germany,
per quarter-hour: the day-ahead market price and the live imbalance price
(the price grid operators charge for deviations). Tomorrow's day-ahead prices
appear after they are published, around 13:00 CET. Tap a country at the top
to switch. Touch and drag on a chart to read a quarter-hour's prices. The
round arrow at the top right refreshes.

TRYING PRICE ALERTS

1. Scroll to "Alerts for Belgium".
2. Enter -500 in "Imbalance above" (use the ± button for the minus sign).
3. Tap "Save alerts" and allow notifications.
Because the imbalance price is practically always above -500 EUR/MWh, a
notification arrives within about 5 to 20 minutes, and again for each new
quarter-hour. To stop it, clear the field and tap "Save alerts" again.

Day-ahead alerts arrive once a day, when tomorrow's prices are published.

DATA AND DELETION

There are no accounts, so there is no account to delete. The only data stored
for a device is its push token and the alert thresholds. Clearing all alert
fields for a country and tapping "Save alerts" deletes them; tokens are also
removed automatically when the app is uninstalled. The ideas box sends the
typed text to the developer by email; it is not linked to the device.

EXTERNAL SERVICES

Our backend (Supabase) fetches public market data from the ENTSO-E
Transparency Platform, Elia (Belgian grid operator), TenneT (Dutch grid
operator) and netztransparenz.de (German grid operators). Notifications are
sent through Expo's push service and Apple Push Notification service. No ads,
no analytics, no tracking.

REGIONS

The data covers Belgium, the Netherlands and Germany; the app is useful
anywhere these markets matter.
```
