# Groceries list: how it is stored

For anything that needs to read or change the list besides the page itself (a phone widget, say).
The page is `groceries/index.html`; everything below is what it does.

## Where the list lives

Not on `main`. It is on its own branch, `groceries-data`, of `adarsharon/adarsharon.github.io`, so saving never rebuilds the site.

- `groceries/data.json`: the list, encrypted.
- `groceries/inbox/<id>.json`: items waiting to be added (sent from Siri), encrypted. Usually none.

Reading needs no GitHub token (the repository is public):

- `GET https://api.github.com/repos/adarsharon/adarsharon.github.io/contents/groceries/data.json?ref=groceries-data` with `Accept: application/vnd.github.raw+json` (always current), or
- `https://raw.githubusercontent.com/adarsharon/adarsharon.github.io/groceries-data/groceries/data.json` (can lag by a few minutes).

## Opening it

`data.json` is `{ "v": 1, "updated": ISO time, "salt": base64, "inboxKey": public JWK, "blob": base64 }`.

1. The list has a **code** (20 characters, shown under "Share this list" on an unlocked device). Normalise what was typed: lower case, drop everything but `a-z0-9`, turn `i` and `l` into `1`.
2. Key = PBKDF2-SHA256(normalised code, salt = the 16 bytes of `salt`, 600000 iterations) → 32 bytes, used as an AES-256-GCM key. Keep these 32 bytes on the device; never keep the code.
3. `blob` = 12-byte IV, then ciphertext with the 16-byte tag at the end. Decrypt → UTF-8 JSON.

The JSON:

```
{ "v": 1,
  "items": { "<id>": { "t": "milk", "c": 1798800000000, "at": 1798800000000, "done": false, "del": false } },
  "settings": { "ghToken": "...", "tokenFrom": ISO time, "inboxPrivate": private JWK, "code": "....." },
  "applied": ["<inbox id>", ...] }
```

- `t` text, `c` when it was added, `at` when it last changed (both in ms), `done` ticked ("in the cart"), `del` removed (its `t` is then empty).
- `settings.ghToken` is a GitHub token with Contents read and write on this repository. It is what saves the list. Treat it as a secret.

## Showing it

Ignore items with `del`. Group the rest by text, compared after NFC, lower case, single spaces and trim: the same thing added twice is one line.
A line is ticked if every item in its group is `done`. To buy: unticked lines, newest `c` first. In the cart: ticked lines, newest `at` first.

## Changing it

Every change sets the item's `at` to now (or its old `at` + 1 if that is later).

- Tick or untick a line: set `done` on every item in its group.
- Add: if an unticked line with the same text exists, do nothing; if a ticked one exists, untick it and set `c = at`; otherwise add a new item under a random id.
- Clear the cart: for each ticked item set `del: true`, `t: ""`.

## Saving (and never overwriting the other phone)

All calls carry `Authorization: Bearer <ghToken>`, under `https://api.github.com/repos/adarsharon/adarsharon.github.io`.

1. `GET /git/ref/heads/groceries-data` → head commit. `GET /git/commits/<head>` → its tree. `GET /git/trees/<tree>?recursive=1` → the files.
2. If `groceries/data.json` there is not the version you last read, fetch it (`GET /git/blobs/<sha>`), open it, and **merge**: for each item id keep the copy with the larger `at` (on a tie, removed beats not removed, then ticked beats unticked). Take `ghToken`/`tokenFrom` from whichever side has the later `tokenFrom`. `applied` is the union, newest 300.
3. Drop items with `del` older than 30 days. Encrypt with a fresh IV. `POST /git/trees` with `base_tree` and the new `groceries/data.json` as `content`; `POST /git/commits` with message `Update data` and the head as parent; `PATCH /git/refs/heads/groceries-data`.
4. If the `PATCH` answers 422, the other phone saved in the meantime: start again from step 1.

To notice changes, poll step 1's first call (one small request); nothing else is needed while the head has not moved.
On a 401 the token was replaced: read `data.json` without a token, open it, merge, and use the `ghToken` found there.

## The inbox

Each file is `{ "v": 1, "epk": public JWK, "iv": base64, "ct": base64 }`: ECDH P-256 between `epk` and `settings.inboxPrivate` gives an AES-256-GCM key; decrypting gives `{ "items": ["Milk", ...], "at": ms }`.
For a file whose id (its name without `.json`) is not in `applied`: add each item as above, using id `<file id>:<index>` and time `at + index`, then put the file id in `applied`.
Remove the file in the same save (a tree entry with `"sha": null`). Two devices doing this at once end up with the same items, because the ids are the same.

## Sending items in from outside

`POST /dispatches` with `{ "event_type": "groceries", "client_payload": { "text": "milk\neggs" } }` (one item per line; `"items": [...]` also works).
`.github/workflows/groceries.yml` runs `groceries/inbox-add.mjs`, which encrypts the items to `inboxKey` and writes the inbox file.
