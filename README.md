# Battle Tracker

Battle Tracker helps a game master run tabletop encounters with commanders, squads, NPCs, loot, and victory points. Choose **Play Offline** for a single-device game, or create a lobby and give players its code. Players can use their phones to follow turns, submit actions, and claim returning characters.

## Run locally

Install Node.js 22.12 or later, then run `npm ci` and `npm run dev`. Open the Vite URL it prints. Multiplayer uses anonymous Firebase Authentication and Cloud Firestore. The Firebase web client configuration is in `src/firebase.js`.

## Use a projector

Connect the projector and choose **Win + P → Extend** before opening the GM screen. Select **Open Table Display** on the GM screen, move the new window onto the projector, and select **Full screen**. The two windows work together on the same computer in offline games and multiplayer lobbies.

The table sees active combatants, HP, resolved attacks, and each award when you reveal it. To project a round timer, select **Timers → Show on table** for that timer. Refreshing the table window restores its current view. If you refresh the GM window, select **Open Table Display** again.

## Save and resume

Use **Settings → Save Game** to download a JSON file and **Load Game** to restore it. The file includes GM notes, so keep the full save with the GM. Version 1 includes round timers, commander tokens, turn progress, and awards. The loader also accepts older unversioned saves.

Refreshing a live GM screen reconnects to the campaign. **End Game** explicitly ends the lobby for everyone. Players receive the shared game state. GM notes and archives are stored in the GM's private document.

## Checks

- `npm test` runs the React and save-file regression tests.
- `npm run lint` checks the source.
- `npm run build` creates the static app in `dist` for the configured `/hp-counter/` base path.
- With the Firebase CLI and Java installed, run `firebase emulators:exec --only firestore --project demo-battle-tracker "npm run test:firestore"` to exercise permissions, concurrent claims, and persistence. The suite uses a demo project on localhost port 8085.

## Multiplayer release

If players can join but the GM gets a permissions error on **Start Game**, check which Firestore rules are active. The GM must be able to write both `campaigns/{code}` and `campaigns/{code}/private/{gmUid}` in the same transaction. A rule for the campaign document alone covers only the first write. The normal local development server also uses the Firebase project in `src/firebase.js`.

Deploy the matching Firestore rules and web client together. Review the target Firebase project before publishing `firestore.rules`. The existing `npm run deploy` script publishes the website to GitHub Pages. It does not publish database rules. When upgrading an active legacy campaign, the GM must reopen it to migrate shared notes into the private document before players can reconnect.
