# Next Stop tests

Browser tests for the app in `nextstop/app`, run in Chromium with Playwright against a fake backend
(`mock.js`), so they never touch the real database or spend Claude imports.

```bash
npm i -D playwright && npx playwright install chromium   # once
node nextstop/tests/run.js                               # every test
node nextstop/tests/run.js fixes talk                    # just these
```

The runner serves the repository at http://localhost:8765 and prints each file's result. Screenshots the tests
take go to a temporary folder (`nextstop-tests` in your system's temp directory), never into the repo.

| File | What it covers |
|---|---|
| fixes | trip matching ("Add all" only adds the trip's own places), sidebar search, cost estimate errors, photo thumbnails, delete with Undo |
| e2e | saving links, imports, search, regions, plans, sharing a trip link, alerts — the main end-to-end run |
| ux, days, drag | layout, how many days, dragging stops between days |
| money, hist | costs and who owes who, "When can I go?", Planning → Booked → Travel history |
| off | offline use |
| recap, files | trip recap and journal photos, travel documents |
| acct, delacct | account panel, deleting an account |
| geo, region, levels, plural | place search, regions and areas, country/region/city levels, plurals in search |
| talk | votes and comments on places, most wanted first, read-only for viewers |
| hours | warnings for stops planned on a day the place is closed, and reading hours wording safely |
| ideas | publishing a trip as a public trip idea, the Trip ideas page, nothing private on it, using one as a template, taking it down |
| fares | flight prices on Costs: cheapest month, price for the dates, booking links with the partner marker, watching a price, hidden without the key |
| fares_srv | the server's flight-price code (`ns-claude/fares.ts`) against a fake Travelpayouts, and that `ns-fares` has the same copy |
| video | “Add the video”: frames sampled on the phone, laid out four to a sheet, sent to Claude in place of the video; bad files, removing it, the try-again screen |
| totrip | “Add to” on the places-found screen: you pick the trip (none chosen for you), saved places added without copies, a new plan, or just your ideas |
| simple | a simpler first run: Getting started steps, kind filters only after typing, a 4-item bottom bar, at most four trip tabs with the rest under More, short empty days, votes hidden in a book only you use |
