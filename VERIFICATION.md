# Safecloud 5 verification

> Saved reports, log files and browser captures are in the [full archive](MERGE_README.md#archived-materials). Source checks can be run from this checkout.

Read the release report for the measured results, command counts, platform matrix and deployment limits. It distinguishes native Linux, ARM emulation, Windows compatibility testing, macOS static inspection and verification that still needs hosted or owner-controlled hardware.

| Evidence | Contents |
|---|---|
| [Milestone register](Safecloud-5.0-roadmap.md) | All 32 milestones, implementation paths and acceptance coverage |
| Primary run | Revision, clean tree flag, commands, durations, status and SHA-256 of private logs |
| Test payments | Safebux split, payment refusal, encrypted playback and daily spending limits in Chromium |
| SafeDB | Separate run of the 26 checks and workloads for 8A–8M |
| Feature checks | Eleven workflows exercised from source and with the packaged programs |
| Additional browser checks | Pairing in three browsers, offline Drop storage and pinned Editors tool methods |
| Saved Drop on two HTTPS origins | Browser restart, missing cache writes, approval, inventory transfer and recovery settings removal in Firefox and WebKit |
| Rebuilding with a Jet running | Launch before, during and after the Linux build, with checks of both executable hashes |
| [Concurrent editor saves](verification/5.0-update/editor-flush.cjs) | Manual and automatic saves, confirmations, retained drafts and rejected writes. See the updated browser evidence. |
| Website handoff | Six browser sessions covering consent, advertised capacity, stopping a Drop and the private dashboard |
| Release workflow | GitHub runner labels, toolchain, pinned actions and validation date |
| Signing rehearsals | Script handling and local Windows test certificates |
| Mac signing format | Offline tests of disposable signatures on both architectures |
| Dependency counts | Unmodified dependency test totals, including failures |
| Earlier attempts | Incomplete and failed checks, their causes and follow-up |
| Platform checks | Launch results and remaining operating system limits |
| Offline viewer | Open the local HTML file after extracting the repository to browse all 126 screenshots |
| Default browser | Automatic Firefox startup, second launch and shutdown |
| Backup recovery | Linux to Windows under Wine and back to Linux |
| Pinned dependencies | Unmodified upstream test commands including failures |
| Measurements | Storage, SQL, encrypted recovery and Activity workloads |
| Screenshots | Reviewed images from real browser sessions |
| [Reproduction](docs/verification.md) | Linux tools, launchers, suite selection, Docker, ACME and isolated guests |
| [Distribution](docs/release-signing.md) | Native workflow, provenance and signing requirements |

Read the evidence offline with `python3 verification/5.0-update/review.py` using Python 3.11 or newer. Append a milestone number or a database code such as `8D` to see its sources and commands. For archive and release checks, see the [delivery instructions](docs/verification.md#check-the-supplied-evidence).

After preparing a complete checkout and installing the tools in the reproduction guide, use these commands from the root.

```sh
npm run verify:5 -- --native --interop --image --kernels --nsm --screenshots
npm run verify:safedb-v2 -- --native
npm run verify:upstream
```

The last command tests the pinned dependencies independently. It returns nonzero for known upstream failures. Check the counts and affected behaviors in the report. A passed Safecloud suite does not erase an upstream failure.

Older folders in `verification/` and `recovery/` describe earlier checkpoints. They do not substitute for a current build or a live deployment test.
