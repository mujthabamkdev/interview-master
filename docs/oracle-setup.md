# Oracle Cloud setup checkpoint

Last verified in the Oracle console: **December 2, 2026**.

## December 2 production follow-up: new Vercel domain

The Vercel project now has `https://personalinterviewer.vercel.app` attached and verified, and its latest production deployment is Ready. The API's configured CORS origins still need to be checked and updated to include this domain while preserving any existing production origin. The repository code reads `INTERVIEW_ALLOWED_ORIGINS` (preferred, comma-separated) or `INTERVIEW_WEB_ORIGIN`; the new domain should be added to the API's existing `/etc/interview-master/api.env`, then the existing API service restarted. No source-code deployment is needed for this configuration-only fix.

On December 2, authenticated Oracle access succeeded in Brave at the user's request. The console still showed **Free Tier**, the existing `interview-master-api` instance **Running**, shape `VM.Standard.E2.1.Micro`, and public IP **129.154.40.71**. The Dynamic Groups list was empty. The enabled, running Compute Instance Run Command plugin explicitly reported missing permission to consume commands; `domain-origin-inspect` and `domain-origin-fix` were both **Expired**. The production frontend at `https://personalinterviewer.vercel.app` loaded in Brave but displayed **The interview service is unavailable**. This confirms the frontend symptom; the live CORS response has not yet been inspected.

After the user approved the VM-only IAM changes, the dynamic group `interview-master-api-run-command` was created on December 2 at 10:41:50 UTC and its saved matching rule was verified as `instance.id = 'ocid1.instance.oc1.ap-hyderabad-1.anuhsljr43gecuqcf3ju26xvm4z6rkmmnnlwugxwbaai6tlxkgrffwsxgzfq'`. Its OCID is `ocid1.dynamicgroup.oc1..aaaaaaaa2xmgox4dvwc5lw4z3u42nfo7l45ffqycenfntjthdtfe3qktpsta`. Do not recreate the group.

The user clicked Create for the policy `interview-master-api-run-command`. Oracle subsequently showed it **Active**, created December 2 at **11:30:00 UTC**. Its OCID is `ocid1.policy.oc1..aaaaaaaaedwco3mp4wec2i7uegedi5jd6qg7v26t53w2626hmj5f45kj2yza`. The saved statement was verified as `Allow dynamic-group id ocid1.dynamicgroup.oc1..aaaaaaaa2xmgox4dvwc5lw4z3u42nfo7l45ffqycenfntjthdtfe3qktpsta to use instance-agent-command-execution-family in tenancy where request.instance.id=target.instance.id`. Do not recreate the group or policy. The user has also approved incidental browser-tab-title visibility while keeping all browser actions limited to the Oracle task.

The read-only command **domain-origin-inspect-v2** was submitted at **11:39:09 UTC** with a 120-second execution timeout, pasted script, and text output. It prints only the execution user, existing API/Caddy unit status, environment-file mode, configured origin lines, and loopback health. It does not print other environment values or create storage resources. As of the **11:50 UTC** check, delivery was **Visible**, execution **Accepted**, and no response was available; the plugin still reported missing permission to consume commands. Oracle's Run Command documentation allows up to 30 minutes after adding an existing VM to a dynamic group. Wait for propagation and recheck the existing command rather than creating duplicates.

An attempt to disable/re-enable only the Run Command plugin to refresh its permission check was rejected by automatic approval review before disabling because that action had not been specifically authorized. It was not retried; the plugin was verified **Enabled / Running**, and the safer alternative is to wait for IAM propagation. Do not bypass that rejection. A conservative origin-update helper is prepared at `/private/tmp/interview-master-origin-update-20261202.py` and passes **15 local checks** for effective-origin preservation, idempotence, rejected ambiguous input, backup creation, and retained file permissions. It has not run on Oracle. Inspect the actual API configuration and service name before using it.

After waiting further and refreshing the management page, two successive read-only attempts to inspect the command status timed out in automatic permission approval review, including the permitted retry. A subsequent local-only browser-runtime diagnostic also timed out in review. These are tooling timeouts, not evidence that Oracle rejected or failed the command. The command's latest execution result is therefore **unverified**. Do not resubmit it or recreate the saved IAM objects. Ask the user to open **Run command → domain-origin-inspect-v2 → Actions → View command details** and report its Response, or resume a scoped read when automatic review is available. No production environment edit or API restart has been submitted.

No CORS environment change or API service restart has been submitted in this follow-up, and no successful VM command execution has been verified. No compute, storage, network-capacity, billing, payment, or account-tier settings were changed. No usable SSH key was found at the exact previously recorded key filename in the project, `.ssh`, Downloads, or Desktop; local network probes were unavailable in the restricted execution environment and are not evidence that the API itself is down.

On December 2, the Oracle console showed **Free Tier**, account type **Promo**, no payment method, and a disabled account-upgrade button. No billing or account-tier settings were changed. Treat this as a dated observation and recheck before future cloud mutations; do not infer an unconditional guarantee against future provider policy changes.

The app's Supabase Site URL and redirect allowlist still refer to `https://interview-master-six.vercel.app`. If GitHub sign-in must work on the new domain, update the Site URL and exact redirect allowlist entry in Supabase as a separate authentication configuration change, then verify callback behavior.

## Current status

The user submitted **Create** for `interview-master-api`. Oracle's Create instance work request **Succeeded (100%)**, and the instance was verified **Running**. Provisioning completed at 03:23:17 UTC (11:23:17 Asia/Kuala_Lumpur).

**The authenticated backend is deployed and verified on the VM.** After explicit user confirmation, the ephemeral public IPv4 address **129.154.40.71** was assigned and verified in the Oracle console. The account was rechecked as Free Tier with no payment method before the change; no upgrade or paid option was enabled. The user has approved the remaining OAuth and web-ingress setup. Guest and cloud TCP 80/443 rules are saved, while the API remains on loopback behind Caddy. Trusted public HTTPS, API access boundaries, Supabase provider activation, and the connected Vercel production deployment are verified. GitHub account consent and authenticated vault checks remain pending.

## Verified instance configuration

- Region: India South (Hyderabad), `ap-hyderabad-1`.
- Availability domain: AD-1; fault domain: FD-3.
- Name: `interview-master-api`.
- Shape: `VM.Standard.E2.1.Micro`, selected as Always Free-eligible.
- Capacity type: on-demand. This is the compute placement setting, not an account upgrade to Pay As You Go.
- Resources: 1 OCPU as displayed by the console, 1 GB memory, 0.48 Gbps network bandwidth.
- Image: platform image `Canonical-Ubuntu-24.04-2026.11.05-0`; catalog price was verified as Free before selection.
- SSH username: `ubuntu`.
- SSH public key attached: `ssh-key-2026-12-01.key.pub`. Key contents and the private key are intentionally excluded from this record.
- Instance metadata service: Version 2 only.
- Boot volume: one attached volume, **47 GB** as displayed after creation (the wizard showed a 46.6 GB default).
- Boot volume in-transit encryption: enabled.
- Custom boot volume size/performance and customer-managed encryption key: not selected.
- Extra attached block volumes: none.
- No backup policy was selected during creation; post-creation backup policy status has not been separately inspected.
- Full Stack Disaster Recovery: not enabled.

The final pre-creation review showed Compute Instance Run Command and Compute Instance Monitoring enabled. Cloud Guard Workload Protection, Custom Logs Monitoring, Vulnerability Scanning, OS Management Hub Agent, Management Agent, RDMA/HPC plugins, Block Volume Management, and Bastion were disabled. These plugin settings have not been separately rechecked after creation.

## Account and billing safeguards

The account-management page was inspected before creation and showed **Free Tier** plan, **Promo** account type, and **no payment method**. The console continued to display the Free Tier banner after creation, stating that the account becomes limited to Always Free resources when the trial ends. No upgrade or paid option was enabled during this setup.

The Codex-wide policy is already recorded in `~/.codex/AGENTS.md` and applies to the main agent, delegated agents, scripts, and automations:

- Never upgrade or convert the account, enable Pay As You Go, add a payment method to enable charges, or accept automatic paid conversion or future billing.
- Never recommend or ask for paid quotas, paid overages, or a paid fallback. If free capacity is unavailable, wait or stop.
- Use only verified Always Free resources within remaining limits. Trial credits, temporary free offers, zero-cost estimates, and budget alerts are not substitutes for Always Free eligibility.
- Verify the account tier, image, shape, storage, backups, networking, public IP, transfer limits, and attached services before each relevant provisioning change. Stop the affected action if eligibility is uncertain.
- Do not promise an unconditional lifetime billing guarantee. The safeguard is the verified non-upgraded account state and Oracle's documented requirement for an explicit upgrade before billing.

Before provisioning, the root-compartment inventories in Hyderabad showed no instances, boot volumes, or block volumes. The selected boot volume therefore fit within Oracle's documented 200 GB combined Always Free boot/block storage allowance at that checkpoint. This is a dated observation, not a substitute for checking current usage before future changes.

The wizard displayed a **$2.76/month** boot volume estimate with a disclaimer that tier unit pricing was not reflected. It was not treated as evidence of free eligibility; the resource allowance was checked separately against Oracle's Always Free documentation.

Official references used during setup:

- [Oracle Always Free resources](https://docs.oracle.com/en-us/iaas/Content/FreeTier/freetier_topic-Always_Free_Resources.htm)
- [Oracle Free Cloud Promotion signup and upgrade terms](https://docs.oracle.com/en-us/iaas/Content/GSG/Tasks/signingup_topic-Sign_Up_for_Free_Oracle_Cloud_Promotion.htm)

## Verified networking

- VCN: `vcn-20261201-1023`.
- Subnet: `subnet-20261201-1023`; configured CIDR `10.0.0.0/24`.
- Primary private IPv4: `10.0.0.245`.
- Public IPv4: **129.154.40.71 (Ephemeral)**, assigned after explicit user confirmation on December 1, 2026.
- Primary VNIC: attached; no network security group assigned.
- Route table: `Default Route Table for vcn-20261201-1023`. Oracle's connectivity review confirmed that the internet gateway and required route already existed.
- The associated default security list was inspected: stateful inbound TCP destination port 22 from `0.0.0.0/0`; ICMP type 3/code 4 from `0.0.0.0/0`; ICMP type 3 from `10.0.0.0/16`; stateful outbound all protocols to `0.0.0.0/0`. This was the initial baseline. After explicit confirmation, two stateful TCP ingress rules were added from `0.0.0.0/0` to destination ports 80 and 443, described as Interview Master Caddy HTTP and HTTPS. The console shows five ingress rules total; no 4317 rule was added. These cloud rules do not independently verify guest SSH authentication settings.
- Oracle offered a connectivity quick action. Its completed review showed an existing internet gateway and the needed route rule, so the action was cancelled without creating an extra gateway or network security group.
- In the VNIC's **Edit Private IP Address** panel, **Ephemeral public IP** was selected and **Update** submitted after the user confirmed public SSH exposure. The resulting IP administration table verified `129.154.40.71 (Ephemeral)` against primary private IP `10.0.0.245`.

The approved public-IP assignment is complete. The user subsequently approved public TCP 80/443 for Caddy; port 4317 must remain private. Retain the Free Tier-only restriction. The public IP is ephemeral and must be rechecked before future connections or DNS changes.

### Approved guest-firewall change

On December 1, 2026, the existing IPv4 input rules were backed up on the VM before adding stateful TCP rules for destination ports 80 and 443. The existing SSH rule and final reject rule were preserved. `netfilter-persistent save` succeeded, and the resulting rule listing was verified. The API was separately confirmed listening only on `127.0.0.1:4317`. The initial public HTTPS probe timed out before cloud ingress was enabled. After the cloud rules were saved, Caddy was validated and restarted to retry certificate issuance; it obtained a trusted Let’s Encrypt certificate. Normal TLS validation now passes and HTTP redirects to HTTPS with 308.

### SSH reachability check

A direct TCP probe to `129.154.40.71:22` returned SSH banner `SSH-2.0-OpenSSH_9.6p1 Ubuntu-3ubuntu13.20`. This verifies network reachability, not authenticated SSH login. The initial sandboxed probe was denied locally; the permitted network probe succeeded.

### Backend deployment verification

- Node.js `v22.22.3` and the Ubuntu Caddy package are installed. The API runs as the unprivileged `interview-master` system user under a hardened systemd unit.
- The API release is installed under `/opt/interview-master/current`; encrypted SQLite data persists in `/var/lib/interview-master`; `/etc/interview-master/api.env` is mode `0600`.
- Loopback checks passed: `/api/health` returned 200 with `deployment: remote`; protected profile access returned 401; local-owner sign-in returned 404; hostile hosts and origins returned 403; the configured frontend origin received the expected CORS response; `/api/config` exposed no secret values.
- A stopped vault-directory copy reopened with the original key and rejected a wrong key. The check preserved the encrypted remote-owner binding required for recovery.
- The GitHub OAuth application is registered as **Interview Master**. Its homepage is `https://interview-master-six.vercel.app`, and its exact callback is `https://moqbbljirnvsnflwdggo.supabase.co/auth/v1/callback`. After GitHub identity verification and explicit destination-specific confirmation, its client secret was saved directly in Supabase and the provider was verified enabled. Supabase Site URL and its single exact redirect allowlist entry are `https://interview-master-six.vercel.app`. Users without an email remain disallowed. No secret was committed. The browser reaches the expected GitHub read-only email consent screen; account consent and authenticated callback checks remain pending.
- Caddy and the API services are active. Caddy listens on public 80/443; the API was rechecked on `127.0.0.1:4317` only. Public health returns 200, unauthenticated or invalid-token profile requests return 401, local-owner sign-in returns 404, hostile origins return 403, the approved frontend CORS header matches exactly, and non-API root requests return 404. Public Auth settings report GitHub enabled. The configured verified-email allowlist matches the single approved email address.

## Connected Vercel production

- Production `INTERVIEW_API_BASE_URL` is `https://interview-master.129.154.40.71.sslip.io`.
- Deployment `dpl_AYGosisGvoUdQich24AF66qBrZAY` is Ready and aliased to `https://interview-master-six.vercel.app`.
- The stable public frontend passes `npm run test:vercel`; its runtime configuration matches the API origin exactly. The browser Connections page reports the hosted service Connected.
- Vercel CLI generated temporary protection access for deployment verification. That bypass secret was removed afterward; the protection settings remain enabled, and the dashboard shows no bypass secret or active shareable links. Stable production checks also pass without the temporary access.

## Remaining release validation

1. Complete the pending GitHub read-only email consent, then verify the callback, live verified-email allowlist acceptance, and authenticated vault persistence across reload and relock. No additional OAuth scopes are requested.
2. Keep optional transcription and Docker labs disabled on this 1 GB Oracle host until resource use and isolation have been evaluated. The local Docker Angular/RxJS integration passes separately.
3. Complete deliberate model-provider turns and real-microphone validation with the intended environment and credentials; these are not covered by public infrastructure checks.
4. Extend the existing stopped-copy key/recovery proof into an isolated deployment restore with authenticated user records.

This checkpoint verifies public HTTPS ingress, API access boundaries, GitHub provider configuration, and Vercel integration. End-to-end authenticated browser and vault-persistence checks await account consent.
