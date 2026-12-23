# Salon Desk Staff APK

Same setup as the owner APK (`../android`), different package: `in.whitemagicfashions.salondesk.staff`.
It opens https://twilight-term-94ef.unitedbuz.workers.dev/staff/ as a full-screen app.

Build (on a computer with Android Studio or Gradle 8 + JDK 17 + Android SDK 34):

1. Use the SAME release keystore as the owner APK (alias `salondesk`). Then the existing fingerprint in
   `public/.well-known/assetlinks.json` already covers this package and the app opens without a browser bar.
2. In this folder, in your own terminal (type the password there, never in chat):
   `KS_FILE=/path/to/release.keystore KS_PASS=<your keystore password> gradle assembleRelease`
3. APK: `app/build/outputs/apk/release/app-release.apk`. Send it to stylists.

If you sign with a different keystore, add its SHA-256 fingerprint for this package in assetlinks.json.
Web changes to the Staff app go live without a new APK.
