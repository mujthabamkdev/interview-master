# Oracle Cloud setup checkpoint

Last verified in the Oracle console: **December 2, 2026**.

## December 2 production follow-up: new Vercel domain

The production domain/API configuration fix is complete for `https://personalinterviewer.vercel.app`. The existing API environment now allows this domain together with `https://interview-master-six.vercel.app`, and `interview-master-api.service` was restarted successfully. Public HTTPS health, approved-origin GET/preflight responses, hostile-origin rejection, authentication protection, and the frontend runtime API URL all passed verification on December 2. GitHub account consent, the authenticated callback, and authenticated vault persistence remain unverified.

On December 2, authenticated Oracle access succeeded in Brave at the user's request. The console still showed **Free Tier**, the existing `interview-master-api` instance **Running**, shape `VM.Standard.E2.1.Micro`, and public IP **129.154.40.71**. The Dynamic Groups list was empty. The enabled, running Compute Instance Run Command plugin explicitly reported missing permission to consume commands; `domain-origin-inspect` and `domain-origin-fix` were both **Expired**. The production frontend at `https://personalinterviewer.vercel.app` loaded in Brave but displayed **The interview service is unavailable**. This confirms the frontend symptom; the live CORS response has not yet been inspected.

After the user approved the VM-only IAM changes, the dynamic group `interview-master-api-run-command` was created on December 2 at 10:41:50 UTC and its saved matching rule was verified as `instance.id = 'ocid1.instance.oc1.ap-hyderabad-1.anuhsljr43gecuqcf3ju26xvm4z6rkmmnnlwugxwbaai6tlxkgrffwsxgzfq'`. Its OCID is `ocid1.dynamicgroup.oc1..aaaaaaaa2xmgox4dvwc5lw4z3u42nfo7l45ffqycenfntjthdtfe3qktpsta`. Do not recreate the group.

The user clicked Create for the policy `interview-master-api-run-command`. Oracle subsequently showed it **Active**, created December 2 at **11:30:00 UTC**. Its OCID is `ocid1.policy.oc1..aaaaaaaaedwco3mp4wec2i7uegedi5jd6qg7v26t53w2626hmj5f45kj2yza`. The saved statement was verified as `Allow dynamic-group id ocid1.dynamicgroup.oc1..aaaaaaaa2xmgox4dvwc5lw4z3u42nfo7l45ffqycenfntjthdtfe3qktpsta to use instance-agent-command-execution-family in tenancy where request.instance.id=target.instance.id`. Do not recreate the group or policy. The user has also approved incidental browser-tab-title visibility while keeping all browser actions limited to the Oracle task.

The read-only command **domain-origin-inspect-v2** was submitted at **11:39:09 UTC** with a 120-second execution timeout, pasted script, and text output. It prints only the execution user, existing API/Caddy unit status, environment-file mode, configured origin lines, and loopback health. It does not print other environment values or create storage resources. As of the **11:50 UTC** check, delivery was **Visible**, execution **Accepted**, and no response was available; the plugin still reported missing permission to consume commands. Oracle's Run Command documentation allows up to 30 minutes after adding an existing VM to a dynamic group. Wait for propagation and recheck the existing command rather than creating duplicates.

An attempt to disable/re-enable only the Run Command plugin to refresh its permission check was rejected by automatic approval review before disabling because that action had not been specifically authorized. It was not retried; the plugin was verified **Enabled / Running**, and the safer alternative is to wait for IAM propagation. Do not bypass that rejection. A conservative origin-update helper is prepared at `/private/tmp/interview-master-origin-update-20261202.py` and passes **15 local checks** for effective-origin preservation, idempotence, rejected ambiguous input, backup creation, and retained file permissions. It has not run on Oracle. Inspect the actual API configuration and service name before using it.

After waiting further and refreshing the management page, two successive read-only attempts to inspect the command status timed out in automatic permission approval review, including the permitted retry. A subsequent local-only browser-runtime diagnostic also timed out in review. These are tooling timeouts, not evidence that Oracle rejected or failed the command. The command's latest execution result is therefore **unverified**. Do not resubmit it or recreate the saved IAM objects. Ask the user to open **Run command → domain-origin-inspect-v2 → Actions → View command details** and report its Response, or resume a scoped read when automatic review is available. No production environment edit or API restart has been submitted.

No CORS environment change or API service restart has been submitted in this follow-up, and no successful VM command execution has been verified. No compute, storage, network-capacity, billing, payment, or account-tier settings were changed. No usable SSH key was found at the exact previously recorded key filename in the project, `.ssh`, Downloads, or Desktop; local network probes were unavailable in the restricted execution environment and are not evidence that the API itself is down.

On December 2, the Oracle console showed **Free Tier**, account type **Promo**, no payment method, and a disabled account-upgrade button. No billing or account-tier settings were changed. Treat this as a dated observation and recheck before future cloud mutations; do not infer an unconditional guarantee against future provider policy changes.

Earlier, the app's Supabase Site URL and redirect allowlist referred to `https://interview-master-six.vercel.app`. During the subsequent December 2 reboot follow-up, the authenticated URL Configuration page was refreshed and both saved values were verified as `https://personalinterviewer.vercel.app`, with one exact redirect entry. The organization still displayed Free plan. No Supabase settings were changed during that verification; end-to-end callback validation remains pending.

### CLI recovery follow-up on December 2

The user installed OCI CLI and authenticated its default security-token profile. Read-only CLI access succeeded with approved network access. The existing VM is still **Running**, shape `VM.Standard.E2.1.Micro`, with public IP **129.154.40.71**. The saved dynamic group and exact VM-only policy above were both rechecked as **Active**; neither was recreated or edited. The old `domain-origin-fix` command's delivery state remains **Expired**.

After the user explicitly authorized **only the Run Command plugin refresh**, the plugin's desired state was changed from Enabled to Disabled using an ETag guard and then restored to Enabled. Both changes were read back. The final complete agent configuration exactly matched its saved baseline: Compute Instance Monitoring remained enabled and all other plugin settings were preserved. The guest never reported a Stopped state during the bounded observation, so this confirms restoration of the control-plane configuration, not a successful guest-plugin restart.

At **12:35:37 UTC (20:35:37 Asia/Kuala_Lumpur)**, `domain-origin-inspect-v2` was still **Visible / Accepted**, with no response and no execution update since 11:39:09 UTC. The plugin still reported the permission diagnostic above, dated 11:25:27 UTC; all reported agent timestamps were similarly stale. No duplicate command was submitted. Public `/api/health` returned **HTTP 502 from Caddy**, including earlier probes with no Origin, the new Vercel origin, and the existing Vercel origin. This is an upstream-health failure; CORS cannot yet be verified through it.

The local SSH agent has no identities. No file matched the recorded SSH-key filename or its dated filename prefix in the previously checked locations. The standard local RSA public key does not match the VM's authorized public-key fingerprint, and no existing known-host entry was found for this IP. No private key contents were printed and no SSH keys were added. A graceful reboot of the existing VM is a possible next recovery step, but has **not** been submitted or specifically approved; the last approval was limited to the plugin refresh. No production environment edit, API-service restart, source deployment, resource creation, capacity change, billing change, or account-tier change was made in this CLI follow-up.

### Approved graceful reboot and domain verification on December 2

After the user approved the graceful reboot with “go ahead,” one ETag-guarded **SOFTRESET** was submitted for the existing `interview-master-api` instance. Oracle returned **STOPPING**, then a read-back showed **RUNNING** with the same `VM.Standard.E2.1.Micro` shape. The existing public and private addresses remained **129.154.40.71** and **10.0.0.245**. No duplicate reboot, resource creation, resize, network edit, billing change, payment change, or account-tier change was submitted. The console was rechecked and still displayed **Free Tier account**.

At **13:01:33 UTC (21:01:33 Asia/Kuala_Lumpur)**, public `/api/health` returned **HTTP 200** with `ok: true` and `deployment: remote`. The new frontend's public `runtime-config.js` returned HTTP 200 and pointed to `https://interview-master.129.154.40.71.sslip.io`. At **13:02 UTC**, API health GET/OPTIONS checks with the new Vercel Origin both returned **403**, with “This origin is not allowed.” The old Vercel Origin received **200 / 204** with its exact Access-Control-Allow-Origin header; a hostile test Origin remained **403 / 403**. Thus the reboot recovered API availability, while the new-domain CORS configuration still needs correction.

The Run Command plugin reported a fresh **13:03:19 UTC** heartbeat, **RUNNING**, with no diagnostic message. The previous `domain-origin-inspect-v2` request was confirmed **Expired**. One new read-only command, `domain-origin-inspect-after-reboot-20261202` (`ocid1.instanceagentcommand.oc1.ap-hyderabad-1.amaaaaaa43gecuqaqiuld5hsg25hnye3lrb3yffkwrajlwa3tojbvhbwnrna`), was submitted at **13:07:14 UTC**. It was **ACKED**, executed, and finished at **13:09:41 UTC** with exit 1. Its output confirmed execution as `ocarun`, and both `caddy.service` and `interview-master-api.service` active/running, then stopped at `sudo: a password is required`. No environment edit or service restart occurred.

A separate read-only privilege inspection, `domain-origin-privilege-inspect-20261202` (`ocid1.instanceagentcommand.oc1.ap-hyderabad-1.amaaaaaa43gecuqago3yr5cffiyojxxrlmncvah4zz6jztokne6otzcietea`), was submitted at **13:11:17 UTC**. It was **ACKED**, executed, and finished at **13:13:21 UTC** with exit 1. It verified that the API unit reads `/etc/interview-master/api.env`, runs as `interview-master`, and resides at `/etc/systemd/system/interview-master-api.service`. The configuration directory is **0700 root:root**; `ocarun` received Permission denied when inspecting the environment file, and `sudo -n -l` also required a password. This establishes the remaining access blocker: Run Command delivery works, but its guest user cannot perform the privileged configuration fix. Neither command remains pending; do not resubmit them. No sudoers, IAM, SSH keys, root-only environment contents, or service configuration were changed.

At the final **13:13:35 UTC (21:13:35 Asia/Kuala_Lumpur)** check, public API health remained **200** without Origin, while the new-domain Origin remained **403**. The VM was still **RUNNING**, the Micro shape was unchanged, and all agent desired settings matched the baseline, including enabled Run Command and Compute Instance Monitoring. To finish, use an existing authenticated `ubuntu`/root session on this VM (or its matching locally available SSH key), inspect only the two origin settings, run the prepared conservative origin helper as administrator, restart only `interview-master-api.service`, and verify new/old-origin GET and preflight behavior plus hostile-origin rejection. Do not grant broad `ocarun` sudo access, create replacement resources, redeploy the dirty checkout, or change any billing/tier setting. Supabase redirects are already saved correctly; authenticated callback and vault checks remain unverified.

### SSH origin fix completed on December 2

The user supplied the existing VM's matching SSH-key path. Authenticated SSH verified user `ubuntu` and hostname `interview-master-api`. Privileged inspection confirmed `/etc/interview-master/api.env` was **0600 root:root** and its effective origin came from `INTERVIEW_WEB_ORIGIN=https://interview-master-six.vercel.app`.

The prepared conservative helper created `/etc/interview-master/api.env.before-personalinterviewer-20261202`, then atomically added `INTERVIEW_ALLOWED_ORIGINS=https://interview-master-six.vercel.app,https://personalinterviewer.vercel.app`. The fallback setting and unrelated environment values were preserved. Configuration read-back and file ownership/mode matched the expected result. Only `interview-master-api.service` was restarted, and its post-restart checks passed, so rollback was unnecessary. No source deployment, cloud-resource creation, resource-capacity change, billing change, payment change, or account-tier change occurred during this fix.

Verification succeeded through loopback with the configured API Host header and independently through public HTTPS from the Mac:

- Both approved origins received **GET 200 / OPTIONS 204** with their exact `Access-Control-Allow-Origin` values and the required Authorization/Content-Type preflight headers.
- An untrusted origin received **GET 403 / OPTIONS 403** without an allow-origin header.
- An unauthenticated request to `/api/sessions` received **401**, with the new domain's CORS header.
- `/api/config` returned **200**, remote deployment mode, GitHub enabled, and the expected Supabase project URL. No authentication tokens or provider credentials were printed.
- The new frontend and its `runtime-config.js` returned **200**. The homepage loads the runtime configuration, whose API base is `https://interview-master.129.154.40.71.sslip.io`.

A direct loopback request using `Host: 127.0.0.1:4317` receives the expected API-host rejection. Loopback health probes must use `Host: interview-master.129.154.40.71.sslip.io`. No paid model calls were made. End-to-end GitHub callback and authenticated vault-persistence checks remain pending.

## Current status

**December 2 follow-up:** The production domain/API fix is complete. API health returns **HTTP 200**, and the new Vercel origin passes GET and preflight checks with its exact CORS header. Supabase's saved Site URL and exact redirect entry already use the new domain. GitHub account consent, the authenticated callback, and authenticated vault persistence remain pending; the earlier recovery notes above and original deployment checks below are historical.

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
