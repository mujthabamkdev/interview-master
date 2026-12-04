# File changes

A read-only DSH plugin for reviewing the current Session’s repository from the right sidebar.

## Use

Open the right sidebar, choose **File changes** from its guide, then select a file to read its unified diff. The file tree groups changes by folder; **Refresh** re-reads the Session’s current working directory. The sidebar’s normal refresh action is also bound to this panel.

The comparison uses the branch’s locally cached upstream ref (for example, `origin/main`). When that is not configured, it tries the locally cached `refs/remotes/origin/HEAD` (shown as `origin-head`); if neither local reference is available, it compares with `HEAD` and says so. Refresh does not fetch, push, or contact GitHub. Git is invoked with argument arrays and read-only commands; no shell, patch, checkout, or write operation is used. File diffs are capped so a very large file cannot flood the panel.

The panel uses the live Session’s working directory, discovers the containing Git repository, and requires the DSH Host’s local subprocess provider with Git available. It does not show files ignored by Git or files outside the repository.
