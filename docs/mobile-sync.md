# Mobile Sync

## Client only

Safecloud runs as a Client on iOS and Android. It syncs the user's own folders. It does not serve as a Drop (storage node for other users' data) or a Jet (coordination node).

A Drop needs to respond to chunk requests from arbitrary requesters, 24/7. iOS kills apps that maintain persistent background network connections for serving data to others. Apple would reject an app that uses background modes for this purpose. Android allows it via a Foreground Service with a persistent notification, but users see "Safecloud is running" in their notification shade permanently, battery stats blame the app, and the experience is poor. The Node.js binary on a desktop or server is the right platform for Drop and Jet roles.

## Platform capabilities

| Capability | iOS | Android |
|---|---|---|
| Background file transfer | Background URL Session — OS-managed, survives app suspension | WorkManager + Foreground Service |
| Silent wake-up | Silent push (`content-available:1`) — 30 seconds of processing | FCM data message — 10 minutes of processing |
| Periodic check | BGTaskScheduler — OS picks timing | WorkManager periodic — 15-minute minimum interval |
| Persistent connection | No. iOS kills background sockets. | Foreground Service with notification. |

## Sync flow

1. A Streams message arrives on the folder's stream (another device synced a file). The Jet sends a silent push notification to the mobile device.
2. The app wakes. On iOS, it has approximately 30 seconds of processing time. On Android, approximately 10 minutes via a FCM data message handler.
3. The app fetches the manifest CID from the Streams message, downloads the manifest, and diffs it against the local index.
4. Changed chunks are identified. The app starts a Background URL Session (iOS) or WorkManager download task (Android) for each chunk.
5. The OS handles the transfers in the background, even if the app is suspended. iOS wakes the app briefly on completion of each transfer. Android runs the WorkManager chain.
6. The app decrypts chunks with HKDF-derived keys, writes files to the local folder, and updates the local SQLite index.

## What syncs to mobile

Selective sync is the default on mobile. The manifest (file names, sizes, structure) downloads immediately so the user can browse the full folder tree. File content downloads only for selected paths.

Typical configuration: sync Documents and a few project folders. Photos stay on the phone as a Backup folder (upload only — photos taken on the phone are chunked, encrypted, and uploaded). Large folders like source code repositories stay as cloud placeholders that fetch on demand when the user opens a specific file.

## Battery impact

Battery consumption is comparable to Dropbox or Google Drive. The app runs only during active transfers. The OS schedules transfers around power and network conditions — it delays non-urgent downloads when the battery is low or the device is on cellular data.

On iOS, Background URL Session transfers are coalesced by the OS and use the system's shared networking stack, which is more efficient than app-level networking. On Android, WorkManager respects battery optimization policies and defers work appropriately.

The app does no continuous background processing. Between sync events, it is not running. The only background trigger is a silent push notification from the Jet when a Streams message arrives.

## Implementation

The mobile app is a thin wrapper around the same JavaScript classes used by the desktop agent: `Sync.js`, `SharedFolder.js`, `Index.js`, and `Manifest.js`. The platform-specific layer handles background transfer scheduling and push notification processing.

**iOS.** Swift wrapper. `URLSession.background` for file transfers. `UNNotificationServiceExtension` for silent push processing. `BGTaskScheduler` for periodic rescan (the OS decides when to run it — typically once every few hours). Core Data or SQLite for the local index. FileProvider extension for Files.app integration (Safecloud folders appear in the iOS Files app alongside iCloud Drive and other providers).

**Android.** Kotlin wrapper. `WorkManager` with constraints (network available, battery not low) for background sync. `FirebaseMessagingService` for FCM data messages. `ContentProvider` for SAF (Storage Access Framework) integration (Safecloud folders appear in the Android file picker). Room or SQLite for the local index.

The cryptographic core (HKDF, AES-256-GCM, Buzhash CDC) runs in JavaScript via the embedded engine (JavaScriptCore on iOS, V8 on Android) or as a native port of the same algorithms. Performance-sensitive operations (chunk encryption, hash computation) may use native crypto APIs (CommonCrypto on iOS, javax.crypto on Android) for speed.
