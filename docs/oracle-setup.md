# Oracle Cloud setup checkpoint

Last verified in the Oracle console: **December 1, 2026**.

## Current status

The user submitted **Create** for `interview-master-api`. Oracle's Create instance work request **Succeeded (100%)**, and the instance was verified **Running**. Provisioning completed at 03:23:17 UTC (11:23:17 Asia/Kuala_Lumpur).

**The backend has not been deployed or verified.** The instance has no public IP and is not reachable directly from the internet. Public IP assignment and internet connectivity were proposed, but approval is still pending; the request to document this checkpoint does not authorize those changes.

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

## Verified networking and pending changes

- VCN: `vcn-20261201-1023`.
- Subnet: `subnet-20261201-1023`; configured CIDR `10.0.0.0/24`.
- Primary private IPv4: `10.0.0.245`.
- Public IPv4: **not assigned**.
- Primary VNIC: attached; no network security group assigned.
- Route table: `Default Route Table for vcn-20261201-1023`. Its route rules and the subnet security-list rules have not yet been inspected.
- Oracle offered a quick action to connect the public subnet to the internet by configuring an internet gateway, network security group, and route table. That action was not applied.
- The VNIC's **Edit Private IP Address** panel was opened for inspection. **No public IP** remained selected; ephemeral and reserved public IP options were available. No update was submitted.

The next proposed access change is an Always Free-eligible ephemeral public IP plus internet connectivity for key-based SSH on port 22. **Obtain the required confirmation before applying public exposure**, verify current Free Tier eligibility and network rules, and keep application ports closed until their deployment and security requirements are established. Do not assume attaching an IP alone creates a working or appropriately restricted route.

## Remaining deployment work

1. Obtain confirmation for the proposed public network access, verify its free eligibility and exact rules, then apply and test connectivity.
2. Deploy the authenticated companion API with persistent storage, a dedicated vault key, Supabase GitHub authentication, and TLS. Follow the [hosted companion instructions](../README.md#hosted-companion-deployment); never commit secrets or SSH private keys.
3. Keep optional local transcription and Docker labs disabled until resource use and isolation have been evaluated on this 1 GB host.
4. Set Vercel `INTERVIEW_API_BASE_URL` to the verified public TLS API origin and redeploy the frontend.
5. Verify the deployed health endpoint, authentication and allowlist, persistence, and frontend-to-API integration before declaring deployment complete.

This checkpoint records infrastructure provisioning only. SSH connectivity, server software installation, API deployment, TLS, Vercel integration, and end-to-end validation remain unverified.
