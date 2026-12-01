# Oracle Cloud setup checkpoint

Last verified in the Oracle console: **December 1, 2026**.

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
