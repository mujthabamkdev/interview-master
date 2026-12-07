window.__ModuleLoader__.load({
  id: '@local/file-changes',
  factory(require) {
    const React = require('react');
    const h = React.createElement;
    const { useCallback, useEffect, useMemo, useRef, useState } = React;

    const PACKAGE = '@local/file-changes';
    const TYPE_ID = PACKAGE;
    const TYPE_KIND = 'git-file-changes';
    const NS = 'fileChanges';

    const RPC_CHANNEL = '/api';

    function createApi(connection) {
      return {
        summary(sessionId, signal) {
          return connection.rpc.call(RPC_CHANNEL, 'fileChanges/summary', { args: { sessionId } }, signal);
        },
        diff(sessionId, path, signal) {
          return connection.rpc.call(RPC_CHANNEL, 'fileChanges/diff', { args: { sessionId, path } }, signal);
        },
      };
    }

    const copy = {
      title: 'File changes',
      description: 'Compare this session’s files with its local GitHub tracking reference.',
      refresh: 'Refresh',
      loading: 'Reading the repository…',
      unavailable: 'The repository could not be read. Check that Git is available and the session workspace can be opened, then refresh.',
      gitUnavailable: 'Git is unavailable in this local runtime. Install Git or make it available on PATH, then refresh.',
      workspaceUnavailable: 'The session workspace folder could not be resolved. Reopen the session from its local folder, then refresh.',
      sessionClosed: 'This session is closed or unavailable. Reopen it before trying again.',
      statusTooLarge: 'The repository change list is too large to read. Narrow the change set, then refresh.',
      diffTooLarge: 'The repository diff index is too large to read. Narrow the change set, then refresh.',
      requestFailed: 'The request to read local Git data failed. Check the session workspace and refresh.',
      notGit: 'This session folder is not inside a Git repository. Open a repository folder and refresh.',
      changedFiles: 'changed files',
      filesTruncated: 'Some changed files are hidden because the list is capped.',
      noChanges: 'No files differ from this comparison point.',
      chooseFile: 'Choose a file to inspect its diff.',
      diffLoading: 'Reading diff…',
      diffError: 'The diff could not be read. Refresh and try again.',
      diffTruncated: 'Diff shortened to keep the sidebar responsive.',
      compare: 'Comparing with',
      localOnly: 'This view uses local Git data only; it does not contact or fetch from GitHub.',
      noUpstream: 'No cached branch upstream or origin/HEAD reference is configured; comparison uses HEAD.',
      originHeadFallback: 'No branch upstream is configured; comparing with the locally cached origin/HEAD reference.',
      added: 'added',
      modified: 'modified',
      deleted: 'deleted',
      untracked: 'untracked',
      other: 'changed',
    };

    const TOKENS = {
      background: 'var(--dsw-alias-bg-base)',
      border: 'var(--dsw-alias-border-l1)',
      text: 'var(--dsw-alias-label-primary)',
      muted: 'var(--dsw-alias-label-secondary)',
      added: 'var(--dsw-alias-state-success-primary)',
      removed: 'var(--dsw-alias-state-error-primary)',
      changed: 'var(--dsw-alias-brand-primary)',
    };

    function statusCopy(status) {
      if (status === 'A') return copy.added;
      if (status === 'D') return copy.deleted;
      if (status === '?') return copy.untracked;
      if (status === 'M') return copy.modified;
      return copy.other;
    }

    function statusColor(status) {
      if (status === 'A' || status === '?') return TOKENS.added;
      if (status === 'D') return TOKENS.removed;
      return TOKENS.changed;
    }

    function StatusAccessory({ entry }) {
      const status = entry.meta?.changeStatus;
      if (typeof status !== 'string') return null;
      return h('span', {
        title: statusCopy(status),
        'aria-label': statusCopy(status),
        style: {
          color: statusColor(status),
          display: 'inline-flex',
          alignItems: 'center',
          justifyContent: 'center',
          minWidth: '18px',
          fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
          fontSize: '11px',
          fontWeight: 700,
        },
      }, status);
    }

    const TREE_OPTIONS = {
      slots: { accessory: StatusAccessory },
      fallback: null,
    };

    function FileChangesIcon(props = {}) {
      return h('svg', {
        viewBox: '0 0 24 24',
        width: 20,
        height: 20,
        fill: 'none',
        stroke: 'currentColor',
        strokeWidth: 1.6,
        strokeLinecap: 'round',
        strokeLinejoin: 'round',
        'aria-hidden': true,
        className: props.className,
        style: props.style,
      },
      h('path', { d: 'M6.5 3.75h7l4 4v12.5H6.5z' }),
      h('path', { d: 'M13.5 3.75v4h4' }),
      h('path', { d: 'M9 12h5' }),
      h('path', { d: 'M9 15.5h2.2' }),
      h('path', { d: 'M14.5 15.5h2' }));
    }

    function escapedPathName(path) {
      const parts = path.split(/[\\/]/).filter(Boolean);
      return parts[parts.length - 1] || path;
    }

    function expandedDirectories(files) {
      const expanded = new Set(['.']);
      for (const file of files) {
        const parts = file.path.split('/').slice(0, -1);
        for (let index = 1; index <= parts.length; index += 1) {
          expanded.add(parts.slice(0, index).join('/'));
        }
      }
      return [...expanded];
    }

    function preserveExpandedDirectories(expanded, files) {
      const available = new Set(expandedDirectories(files));
      const next = expanded.filter(path => available.has(path));
      if (!next.includes('.')) next.unshift('.');
      return next;
    }

    function invocationValue(result) {
      if (result && result.ok === true) return result.value;
      const error = result?.error;
      throw new Error(error?.message || 'The repository request failed.');
    }

    function makeBody(api, t) {
      return function FileChangesBody(props) {
        const { sessionId, useSessions, renderFactorySlot, useTabInfo } = props;
        const { tab } = useTabInfo();
        const [revision, setRevision] = useState(0);
        const [snapshot, setSnapshot] = useState({ status: 'loading' });
        const [selected, setSelected] = useState(null);
        const [expanded, setExpanded] = useState(['.']);
        const [diff, setDiff] = useState({ status: 'idle' });
        const selectionSession = useRef({ sessionId, hasReadySnapshot: false });
        const sessionDirectory = useSessions(sessions => sessions.byId[sessionId]?.cwd);
        const refresh = useCallback(() => setRevision(value => value + 1), []);

        useEffect(() => tab.actions.bindCommands({ refresh }), [tab.actions, refresh]);

        useEffect(() => {
          let active = true;
          const controller = new AbortController();
          const preserveState = selectionSession.current.sessionId === sessionId
            && selectionSession.current.hasReadySnapshot;
          if (selectionSession.current.sessionId !== sessionId) {
            selectionSession.current = { sessionId, hasReadySnapshot: false };
          }
          setSnapshot({ status: 'loading' });
          if (!preserveState) {
            setSelected(null);
            setExpanded(['.']);
          }
          setDiff({ status: 'idle' });
          api.summary(sessionId, controller.signal).then((result) => {
            if (!active) return;
            const next = invocationValue(result);
            setSnapshot(next);
            if (next.status === 'ready') {
              selectionSession.current.hasReadySnapshot = true;
              setExpanded(previous => preserveState
                ? preserveExpandedDirectories(previous, next.files)
                : expandedDirectories(next.files));
              setSelected(previous => preserveState && previous !== null
                && next.files.some(file => file.path === previous)
                ? previous
                : next.files[0]?.path ?? null);
            }
          }).catch(() => {
            if (active) setSnapshot({ status: 'unavailable', reason: 'request-failed' });
          });
          return () => { active = false; controller.abort(); };
        }, [api, sessionId, revision]);

        useEffect(() => {
          if (snapshot.status !== 'ready' || selected === null) {
            setDiff({ status: 'idle' });
            return undefined;
          }
          let active = true;
          const controller = new AbortController();
          setDiff({ status: 'loading' });
          api.diff(sessionId, selected, controller.signal).then((result) => {
            if (active) setDiff({ status: 'ready', value: invocationValue(result) });
          }).catch(() => {
            if (active) setDiff({ status: 'error' });
          });
          return () => { active = false; controller.abort(); };
        }, [api, sessionId, selected, snapshot.status, revision]);

        const files = snapshot.status === 'ready' ? snapshot.files : [];
        const treeEntries = useMemo(() => files.map(file => ({
          path: file.path,
          name: escapedPathName(file.path),
          meta: { kind: 'file', changeStatus: file.status },
        })), [files]);
        const tree = snapshot.status === 'ready'
          ? renderFactorySlot('sidebar.files.tree', {
            root: '.',
            entries: treeEntries,
            expanded,
            current: selected ?? undefined,
            onToggle: (entry, open) => {
              setExpanded(previous => {
                const next = new Set(previous);
                if (open) next.add(entry.path);
                else {
                  for (const path of next) {
                    if (path === entry.path || path.startsWith(`${entry.path}/`)) next.delete(path);
                  }
                }
                return [...next];
              });
            },
            onOpen: entry => setSelected(entry.path),
          }, TREE_OPTIONS)
          : null;

        const statusLabel = (status, reason) => {
          if (status === 'loading') return t('loading');
          if (status === 'not-git') return t('notGit');
          if (status === 'ready') return null;
          if (reason === 'git-unavailable') return t('gitUnavailable');
          if (reason === 'workspace-unavailable') return t('workspaceUnavailable');
          if (reason === 'session-closed') return t('sessionClosed');
          if (reason === 'status-too-large') return t('statusTooLarge');
          if (reason === 'diff-too-large') return t('diffTooLarge');
          if (reason === 'request-failed') return t('requestFailed');
          return t('unavailable');
        };
        const statusMessage = statusLabel(snapshot.status, snapshot.reason);
        const fileCount = snapshot.status === 'ready'
          ? `${snapshot.totalFiles} ${t('changedFiles')}`
          : '';
        const rootName = snapshot.status === 'ready'
          ? escapedPathName(snapshot.repositoryRoot)
          : sessionDirectory ? escapedPathName(sessionDirectory) : '';

        const lineStyle = {
          whiteSpace: 'pre',
          padding: '0 10px',
          minHeight: '18px',
          lineHeight: '18px',
        };
        const diffLines = diff.status === 'ready'
          ? diff.value.text.split('\n').map((line, index) => {
            const added = line.startsWith('+') && !line.startsWith('+++');
            const removed = line.startsWith('-') && !line.startsWith('---');
            const hunk = line.startsWith('@@');
            return h('div', {
              key: index,
              style: {
                ...lineStyle,
                color: added ? TOKENS.added : removed ? TOKENS.removed : hunk ? TOKENS.changed : TOKENS.text,
              },
            }, line || ' ');
          })
          : null;

        const top = h('header', {
          style: {
            padding: '12px 14px 10px',
            borderBottom: `1px solid ${TOKENS.border}`,
            flex: '0 0 auto',
          },
        },
        h('div', { style: { display: 'flex', alignItems: 'center', gap: '8px', minWidth: 0 } },
          h('div', { style: { flex: '1 1 auto', minWidth: 0 } },
            h('div', {
              title: snapshot.repositoryRoot || sessionDirectory || '',
              style: { fontSize: '14px', fontWeight: 650, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' },
            }, rootName || t('title')),
            snapshot.status === 'ready' ? h('div', {
              style: { color: TOKENS.muted, fontSize: '12px', marginTop: '3px', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' },
            }, snapshot.branch) : null),
          h('button', {
            type: 'button',
            onClick: refresh,
            'aria-label': t('refresh'),
            title: t('refresh'),
            style: {
              color: TOKENS.text,
              background: 'transparent',
              border: `1px solid ${TOKENS.border}`,
              borderRadius: '6px',
              padding: '5px 8px',
              font: 'inherit',
              cursor: 'pointer',
              flex: '0 0 auto',
            },
          }, t('refresh'))),
        snapshot.status === 'ready' ? h('div', {
          style: { color: TOKENS.muted, fontSize: '11px', lineHeight: 1.45, marginTop: '9px' },
        },
          h('div', null, `${t('compare')} ${snapshot.baseKind === 'head' ? 'HEAD' : snapshot.base}${snapshot.baseKind === 'head' ? '' : ' · local ref'}`),
          h('div', null, t('localOnly')))
          : null);

        const listHeader = snapshot.status === 'ready' ? h('div', {
          style: {
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: '8px',
            padding: '8px 14px 4px',
            color: TOKENS.muted,
            fontSize: '11px',
            flex: '0 0 auto',
          },
        }, h('span', null, fileCount), snapshot.truncated ? h('span', { title: t('filesTruncated') }, '…') : null) : null;

        const listing = statusMessage
          ? h('div', {
            role: 'status',
            style: { color: TOKENS.muted, padding: '18px 14px', fontSize: '12px', lineHeight: 1.5 },
          }, statusMessage)
          : snapshot.status === 'ready' && files.length === 0
            ? h('div', {
              role: 'status',
              style: { color: TOKENS.muted, padding: '18px 14px', fontSize: '12px', lineHeight: 1.5 },
            }, t('noChanges'))
            : snapshot.status === 'ready'
              ? h('div', { style: { flex: '1 1 45%', minHeight: '72px', overflow: 'auto', padding: '2px 6px 8px' } }, tree)
              : null;

        let diffContent;
        if (selected === null || snapshot.status !== 'ready' || files.length === 0) {
          diffContent = h('div', {
            style: { color: TOKENS.muted, padding: '12px 14px', fontSize: '12px' },
          }, t('chooseFile'));
        } else if (diff.status === 'loading') {
          diffContent = h('div', {
            role: 'status',
            style: { color: TOKENS.muted, padding: '12px 14px', fontSize: '12px' },
          }, t('diffLoading'));
        } else if (diff.status === 'error') {
          diffContent = h('div', {
            role: 'status',
            style: { color: TOKENS.muted, padding: '12px 14px', fontSize: '12px' },
          }, t('diffError'));
        } else if (diff.status === 'ready') {
          diffContent = h('div', {
            style: {
              overflow: 'auto',
              minHeight: '48px',
              flex: '1 1 auto',
              padding: '6px 0 10px',
              fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
              fontSize: '11px',
              lineHeight: '18px',
            },
          }, diffLines, diff.value.truncated ? h('div', {
            style: { color: TOKENS.muted, padding: '8px 10px', whiteSpace: 'normal' },
          }, t('diffTruncated')) : null);
        } else {
          diffContent = null;
        }

        const diffPane = h('section', {
          'aria-label': t('title'),
          style: {
            display: 'flex',
            flexDirection: 'column',
            borderTop: `1px solid ${TOKENS.border}`,
            flex: '0 1 48%',
            minHeight: '128px',
            maxHeight: '58%',
          },
        },
          h('div', {
            title: selected || '',
            style: {
              padding: '8px 12px 6px',
              color: TOKENS.muted,
              fontSize: '11px',
              overflow: 'hidden',
              textOverflow: 'ellipsis',
              whiteSpace: 'nowrap',
              flex: '0 0 auto',
            },
          }, selected || t('chooseFile')),
          diffContent);

        return h('div', {
          style: {
            display: 'flex',
            flexDirection: 'column',
            height: '100%',
            minHeight: 0,
            color: TOKENS.text,
            background: TOKENS.background,
            fontSize: '13px',
          },
        }, top, listHeader, listing, snapshot.status === 'ready' && files.length > 0 ? diffPane : null,
          snapshot.status === 'ready' && snapshot.baseKind === 'origin-head' ? h('div', {
            style: { color: TOKENS.muted, fontSize: '11px', lineHeight: 1.45, padding: '0 14px 10px', flex: '0 0 auto' },
          }, t('originHeadFallback')) : null,
          snapshot.status === 'ready' && snapshot.baseKind === 'head' ? h('div', {
            style: { color: TOKENS.muted, fontSize: '11px', lineHeight: 1.45, padding: '0 14px 10px', flex: '0 0 auto' },
          }, t('noUpstream')) : null,
          snapshot.status === 'ready' && snapshot.truncated ? h('div', {
            role: 'note',
            style: { color: TOKENS.muted, fontSize: '11px', padding: '0 14px 10px', flex: '0 0 auto' },
          }, t('filesTruncated')) : null);
      };
    }

    return {
      inject: ['slots', 'locale', 'sidebarRightTabs', 'connection'],
      apply(ctx) {
        const api = createApi(ctx.connection);
        ctx.effect(() => ctx.locale.register(NS, 'en', copy), 'file-changes: English copy');
        const t = ctx.locale.bind(NS);
        const Body = makeBody(api, t);

        ctx.effect(() => ctx.sidebarRightTabs.register({
          id: TYPE_ID,
          kind: TYPE_KIND,
          title: () => t('title'),
          guide: [{
            id: 'changes',
            order: 20,
            title: () => t('title'),
            description: () => t('description'),
            icon: FileChangesIcon,
          }],
        }), 'file-changes: right-sidebar tab type');
        ctx.effect(() => ctx.slots.inject('sidebar.right.pane.tab', () => ctx.slots.register({
          name: 'sidebar.right.pane.tab',
          key: TYPE_ID,
        }, Body)), 'file-changes: right-sidebar body');
        ctx.effect(() => ctx.slots.inject('sidebar.right.pane.tab.title', () => ctx.slots.register({
          name: 'sidebar.right.pane.tab.title',
          key: TYPE_ID,
        }, () => h('span', { style: { fontSize: '12px', fontWeight: 600 } }, t('title')))), 'file-changes: tab title');
      },
    };
  },
});
