# Platforms

Each folder is one adapter for one device OS. `platform.ts` is the contract. Skills: `implement-device`, `fix-device`, `prove-on-device`.

- A platform is one OS at the versions in its `os.versions` (`routeros` is RouterOS 7, not 6). After you test a new version on a device, add it to `os.versions`. If a version has different commands, it is a new platform.
- Before you change an adapter, read the `TRAPS.md` of its platform.
