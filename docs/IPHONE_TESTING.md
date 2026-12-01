# Personal iPhone test

The repository can generate a Safari Web Extension resource bundle for personal
testing. A resource ZIP is not a signed iPhone app. It cannot be installed by
opening it in Files, and it does not filter the native X app.

## Prepared profile

- Use x.com or twitter.com in Safari.
- Google Decisions with a key entered on the iPhone, or the local heuristic.
- Categories, author allowlist, compact blocked cards, reveal and Hide again.
- Replies in opened conversations remain unfiltered.
- Automatic X feedback starts off during this mobile test.
- Desktop `.env` files, Ollama, embeddings, model weights, and local keys are
  excluded from the package. No advertising is included.
- The mobile content script is bundled for Safari; extension modules do not
  need to be exposed as web-accessible resources to x.com.

Run `npm ci`, then `npm run build:ios`. Output:

- `dist/ios-extension/`: sanitized extension resources.
- `dist/jevitor-ios-personal-<version>.zip`: input for Apple's Safari packager.

## Signing and installation

### Mac with Xcode

Run `sh scripts/create-ios-project.sh`. The script finds Apple's current
packager or its older converter name and creates an iOS-only Xcode project.
The project references the sanitized generated resource folder, so rebuilding
that folder updates its extension sources without bundling the desktop repo.
An existing project is preserved to avoid overwriting signing choices.

Open the project in `dist/ios-xcode`, select your signing team for the app and
extension targets, choose the connected iPhone, and Run. Follow Xcode's device
pairing and Developer Mode prompts. Account agreements, certificates, and
signing-team selection remain manual. A Personal Team has time-limited
provisioning and available capabilities depend on Apple's current account
rules; if Xcode cannot provision the Safari target, a Developer Program team
or the cloud route below is required.

### Windows with an existing paid Developer Program membership

Apple now provides Safari Web Extension packaging in App Store Connect. Create
the iOS app record, open Users and Access → Xcode Cloud → Safari Web Extension
Packager, and upload the generated ZIP. After Apple finishes packaging, use an
internal TestFlight build for your own iPhone. Public App Store publication is
not required for this personal test. Enrollment, app records, account access,
and any charges are not created automatically by these scripts.

See Apple's [cloud-packaging instructions](https://developer.apple.com/documentation/safariservices/packaging-and-distributing-safari-web-extensions-with-app-store-connect)
and [Xcode packager instructions](https://developer.apple.com/documentation/safariservices/packaging-a-web-extension-for-safari).

## On the iPhone

Open the containing app once. Enable Jevitor in Settings → Apps → Safari →
Extensions and grant access to x.com. Open x.com in Safari and sign in normally.
From Safari's extension menu, open Jevitor settings and enter your own Google
API key, then use Test key. No key is included in the archive. Without a key,
the local heuristic remains available.

## Verification completed here

`npm run test:ios-package` checks archive resources, relative imports, the
manifest, and exclusion of stale credential files. `npm run test:ios` runs the
packaged code in Playwright WebKit with an iPhone viewport and mocked
WebExtension APIs. Those checks cover touch reveal/re-hide, local filtering,
API relay and media sanitization, persistent settings, and author allowlisting.
They do not replace Apple signing, Safari extension permission checks, or
testing against a logged-in X feed on a physical iPhone. Xcode and an iPhone
are not attached to the current Windows build environment.
