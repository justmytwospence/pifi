#!/usr/bin/env node
import { readFileSync, realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { PiFiError } from "@pifi/protocol";
import { ApiRequestError } from "@pifi/terminal";
import { Command, Option } from "commander";
import type { DriverModule } from "./clients/driver.js";
import { DRIVERS } from "./clients/registry.js";
import { login, pair } from "./commands/auth.js";
import { clientDaemon, clientPair, clientStatus } from "./commands/client.js";
import { clientsBind, clientsForget, clientsList } from "./commands/clients.js";
import {
  configCheck,
  configExport,
  configPlan,
  configReload,
  configStatus,
} from "./commands/config.js";
import {
  coordinatorBackup,
  coordinatorMigrate,
  coordinatorRestore,
  coordinatorStart,
} from "./commands/coordinator.js";
import { decisionsAnswer, decisionsList } from "./commands/decisions.js";
import { defaultDoctorDeps, printDoctor, runDoctor } from "./commands/doctor.js";
import { hostBackup, hostEnroll, hostPiExtension, hostRun, hostStatus } from "./commands/host.js";
import { hostsFolders, hostsList, hostsLocation, hostsScan } from "./commands/hosts.js";
import { projectsDelivery, workspacesRemoveLanded } from "./commands/projects.js";
import { runCommand } from "./commands/run.js";
import {
  scopesCreate,
  scopesDelete,
  scopesEdit,
  scopesList,
  scopesPin,
  scopesRemoveSource,
  scopesSync,
} from "./commands/scopes.js";
import { installService } from "./commands/service.js";
import { tuiCommand } from "./commands/tui.js";
import { up } from "./commands/up.js";
import {
  automationsActivity,
  automationsList,
  automationsRun,
  sessionsImport,
  sessionsList,
  tasksCreate,
  tasksList,
  tasksMove,
} from "./commands/work.js";
import { CliError } from "./config.js";
import { type Ctx, defaultCtx } from "./context.js";

export const CLI_VERSION: string = (
  JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")) as {
    version: string;
  }
).version;

/** Turn any thrown error into a message and exit code. */
export function describeError(err: unknown): { message: string; code: number } {
  if (err instanceof CliError) return { message: err.message, code: err.exitCode };
  if (err instanceof ApiRequestError) {
    return { message: `${err.message}${err.code && err.status ? ` (${err.code})` : ""}`, code: 1 };
  }
  if (err instanceof PiFiError) return { message: `${err.message} (${err.code})`, code: 1 };
  return { message: err instanceof Error ? err.message : String(err), code: 1 };
}

function connectionOptions(cmd: Command): Command {
  return cmd
    .option("--coordinator <url>", "coordinator URL (default: from `pifi login`)")
    .option("--credential <credential>", "device credential (default: from `pifi login`)")
    .option("--data-dir <dir>", "data dir holding admin.token, for local admin access");
}

function connFlags(o: { coordinator?: string; credential?: string; dataDir?: string }) {
  return { coordinator: o.coordinator, credential: o.credential, dataDir: o.dataDir };
}

/** Build the `pifi` program. `ctx` is injectable for tests. */
export function buildProgram(ctx: Ctx = defaultCtx()): Command {
  const program = new Command("pifi")
    .description("PiFi: self-hosted metaharness for Pi coding agents")
    .version(CLI_VERSION)
    .showHelpAfterError()
    .configureOutput({
      writeOut: (s) => ctx.out(s.replace(/\n$/, "")),
      writeErr: (s) => ctx.err(s.replace(/\n$/, "")),
    })
    // Subcommands copy this at creation, so it must come before any `.command(...)`.
    .exitOverride()
    // `pifi run` passes every argument after it to Pi, which needs options to be positional.
    .enablePositionalOptions();

  program
    .command("up")
    .description("Run a standalone coordinator and a local host agent in this process")
    .option("--port <port>", "port", "7400")
    .option("--bind <addr>", "address to listen on (default 0.0.0.0)")
    .addOption(new Option("--host <addr>", "deprecated: use --bind").hideHelp())
    .option("--data-dir <dir>", "data dir (default: PIFI_DATA_DIR or the platform default)")
    .option("--public-url <url>", "URL clients use (default: http://localhost:<port>)")
    .option("--trusted-origins <list>", "comma-separated browser origins to trust")
    .option(
      "--web-dist <dir>",
      "web app bundle to serve (default: PIFI_WEB_DIST or packages/web/dist)",
    )
    .option("--name <name>", "name of the local host (first start only)")
    .option("--dev", "development: trust the Vite dev server origins, debug logs")
    .option("--open", "open the first sign-in link in a browser (default: when interactive)")
    .option("--no-open", "never open a browser")
    .action((o) => up(ctx, o));

  const coordinator = program.command("coordinator").description("Hub coordinator");
  coordinator
    .command("start")
    .description("Run the coordinator (hub mode)")
    .option("--data-dir <dir>", "data dir (env PIFI_DATA_DIR)")
    .option("--listen <host:port>", "listen address (env PIFI_LISTEN, default 0.0.0.0:7400)")
    .option("--public-url <url>", "public URL (env PIFI_PUBLIC_URL)")
    .option("--trusted-origins <list>", "comma-separated origins (env PIFI_TRUSTED_ORIGINS)")
    .option("--web-dist <dir>", "web app bundle (env PIFI_WEB_DIST)")
    .action((o) => coordinatorStart(ctx, o));
  coordinator
    .command("backup <out>")
    .description("Consistent online backup of the coordinator database (VACUUM INTO)")
    .option("--data-dir <dir>", "data dir (env PIFI_DATA_DIR)")
    .action((out, o) => coordinatorBackup(ctx, out, o));
  coordinator
    .command("restore <file>")
    .description("Restore a backup (the coordinator must be stopped)")
    .option("--data-dir <dir>", "data dir (env PIFI_DATA_DIR)")
    .action((file, o) => coordinatorRestore(ctx, file, o));
  coordinator
    .command("migrate")
    .description("Apply pending database migrations without starting")
    .option("--data-dir <dir>", "data dir (env PIFI_DATA_DIR)")
    .action((o) => coordinatorMigrate(ctx, o));

  const host = program.command("host").description("Host agent on this machine");
  host
    .command("enroll")
    .description("Enroll this machine as a host (writes ~/.config/pifi/host.json)")
    .requiredOption("--coordinator <url>", "coordinator URL")
    .option("--token <token>", "host enrollment token (pifi pair host)")
    .option("--secret <secret>", "shared host enrollment secret (PIFI_HOST_ENROLL_SECRET)")
    .option("--name <name>", "host name (default: hostname)")
    .option("--config <path>", "host.json path")
    .action((o) => hostEnroll(ctx, o));
  host
    .command("run")
    .description("Run the host agent in the foreground (waits for host.json when not enrolled)")
    .option("--config <path>", "host.json path (env PIFI_HOST_CONFIG)")
    .option("--state-dir <dir>", "state dir (env PIFI_STATE_DIR)")
    .action((o) => hostRun(ctx, o));
  host
    .command("install-service")
    .description("Install the host agent as a launchd agent (macOS) or systemd user unit (Linux)")
    .option("--config <path>", "host.json path")
    .option("--state-dir <dir>", "state dir (default: the platform default)")
    .option(
      "--instance <name>",
      "run a second host agent beside the default one, e.g. dev; needs --config and --state-dir",
    )
    .option("--print", "print the service file without writing it")
    .option("--no-load", "write the file but do not load it")
    .action(async (o) => {
      await installService(ctx, o);
    });
  host
    .command("backup <out>")
    .description("Consistent backup of the host database")
    .option("--state-dir <dir>", "state dir (env PIFI_STATE_DIR)")
    .action((out, o) => hostBackup(ctx, out, o));
  host
    .command("status")
    .description("Show this host's enrollment, link and Pi status")
    .option("--config <path>", "host.json path")
    .option("--state-dir <dir>", "state dir")
    .option(
      "--instance <name>",
      "a second host agent (install-service --instance); needs --config and --state-dir",
    )
    .option("--json", "JSON output")
    .action((o) => hostStatus(ctx, o));
  host
    .command("pi-extension")
    .description("Print the Pi extension path that lets Pi you start yourself appear in PiFi")
    .action(() => hostPiExtension(ctx));

  const pairCmd = program
    .command("pair")
    .description(
      "Print a single-use sign-in link and QR for a browser, using the admin token: for local servers and recovery",
    )
    .addOption(new Option("--host").hideHelp())
    .option("--coordinator <url>", "local coordinator URL (default: the running one)")
    .option("--data-dir <dir>", "data dir holding admin.token")
    .option("--json", "JSON output")
    .action(async (o) => {
      if (o.host) ctx.err("pifi: `pair --host` is deprecated; use `pifi pair host`");
      await pair(ctx, { ...o, host: o.host === true });
    });
  pairCmd
    .command("host")
    .description("Print a single-use host enrollment token and the command to run on the new host")
    .option("--coordinator <url>", "local coordinator URL (default: the running one)")
    .option("--data-dir <dir>", "data dir holding admin.token")
    .option("--json", "JSON output")
    .action(async (_o, cmd: Command) => {
      // `pair` parses its own options even after `host`: read both levels.
      await pair(ctx, { ...cmd.optsWithGlobals(), host: true });
    });

  program
    .command("login")
    .description(
      "Sign this terminal in by approving it in a browser (writes ~/.config/pifi/client.json)",
    )
    .option("--coordinator <url>", "coordinator URL (default: PIFI_URL or client.json)")
    .option("--name <name>", "device name")
    .option(
      "--token <token>",
      "single-use sign-in link or token from `pifi pair`, instead of browser approval",
    )
    .option(
      "--open",
      "open the approval page in a browser (default: when interactive and not over SSH)",
    )
    .option("--no-open", "never open a browser")
    .action(async (o) => {
      await login(ctx, o);
    });

  connectionOptions(
    program
      .command("doctor")
      .description("Check Node, Pi, git, coordinator, credentials, host link and push"),
  ).action(async (o) => {
    const results = await runDoctor(ctx, defaultDoctorDeps(ctx), connFlags(o));
    const code = printDoctor(ctx, results);
    if (code !== 0) throw new CliError("doctor found failures", code, true);
  });

  const hosts = program.command("hosts").description("Hosts and their checkout locations");
  connectionOptions(hosts.command("list").description("List hosts"))
    .option("--json", "JSON output")
    .action((o) => hostsList(ctx, { ...connFlags(o), json: o.json }));
  connectionOptions(
    hosts
      .command("location <host>")
      .description("Show or change a host's checkout location (quote ~)"),
  )
    .option("--set <path>", "set the checkout location")
    .option("--clear", "disable new managed clones")
    .option("--json", "JSON output")
    .action(async (ref, o) => {
      await hostsLocation(ctx, ref, { ...connFlags(o), set: o.set, clear: o.clear, json: o.json });
    });
  connectionOptions(
    hosts
      .command("folders <host>")
      .description("Deprecated: show the checkout location and migration guidance"),
  )
    .option("--set <folder...>", "replace the folders")
    .option("--add <folder...>", "add folders")
    .option("--remove <folder...>", "remove folders")
    .option("--clear", "remove every folder")
    .option("--json", "JSON output")
    .action(async (ref, o) => {
      await hostsFolders(ctx, ref, {
        ...connFlags(o),
        set: o.set,
        add: o.add,
        remove: o.remove,
        clear: o.clear,
        json: o.json,
      });
    });
  connectionOptions(
    hosts.command("scan <host>").description("Retired: projects come from your Git provider"),
  )
    .option("--json", "JSON output")
    .action(async (ref, o) => {
      await hostsScan(ctx, ref, { ...connFlags(o), json: o.json });
    });

  const sessions = program.command("sessions").description("Sessions");
  connectionOptions(sessions.command("list").description("List sessions"))
    .option("--project <project>", "project id or name")
    .option("--json", "JSON output")
    .action((o) => sessionsList(ctx, { ...connFlags(o), json: o.json, project: o.project }));
  connectionOptions(
    sessions
      .command("import <sessionFile>")
      .description("Import an inactive Pi session file from a host"),
  )
    .option("--host <host>", "host id or name holding the file (default: the only host)")
    .option("--project <project>", "project id or name")
    .option("--json", "JSON output")
    .action(async (file, o) => {
      await sessionsImport(ctx, file, {
        ...connFlags(o),
        host: o.host,
        project: o.project,
        json: o.json,
      });
    });

  // Internal: a view a client daemon opened (and for which client), and the workspace the picker
  // offers first.
  const tuiOptions = (cmd: Command) =>
    cmd
      .addOption(new Option("--auto").hideHelp())
      .addOption(new Option("--no-resume").hideHelp())
      .addOption(new Option("--workspace <id>").hideHelp())
      .addOption(new Option("--client <clientId>").hideHelp());
  const tuiAction = async (sessionId: string | undefined, o: Record<string, any>) => {
    await tuiCommand(ctx, sessionId, {
      ...connFlags(o),
      auto: o.auto === true,
      noResume: o.resume === false,
      workspace: o.workspace,
      client: o.client,
    });
  };
  tuiOptions(
    connectionOptions(
      program
        .command("tui [sessionId]")
        .description(
          "Open a session's Pi terminal, or choose or start one (Ctrl+] detaches; the session keeps running)",
        ),
    ),
  ).action(tuiAction);

  program
    .command("run")
    .description("Start Pi here, held by PiFi (what `pi` should run)")
    .argument("[piArgs...]", "arguments for Pi")
    .allowUnknownOption()
    .allowExcessArguments()
    .helpOption(false)
    .passThroughOptions()
    .action(async (piArgs: string[]) => {
      await runCommand(ctx, piArgs);
    });

  /** `--scope`, `--all`, `--none` and how the session's env file runs pifi. */
  const pairOptions = (cmd: Command, sessionHelp: string) =>
    cmd
      .option("--session <name>", sessionHelp)
      .option("--scope <name>", "mirror this scope (recorded with the coordinator)")
      .addOption(new Option("--view <name>").hideHelp())
      .option("--project <name>", "mirror one project (its scope, created when missing)")
      .option("--all", "mirror every session")
      .option("--none", "mirror nothing")
      .option("--if-unbound", "only when no binding is recorded yet")
      .option("--cli <command>", "how to run pifi")
      .option("--client-config <path>", "client.json to use")
      .option("--force", "replace an existing pairing");
  const pairFlags = (o: Record<string, any>) => ({
    session: o.session,
    scope: o.scope ?? o.view,
    all: o.all,
    none: o.none,
    project: o.project,
    ifUnbound: o.ifUnbound,
    cli: o.cli,
    clientConfig: o.clientConfig,
    force: o.force,
  });

  const collect = (v: string, prev: string[] = []) => [...prev, v];
  /** The old name of a command group: say so on stderr, then run. */
  const renamed = (old: string, now: string) => () =>
    ctx.err(`"pifi ${old}" is now "pifi ${now}"; the old name will be removed`);
  const viewOption = () => new Option("--view <name>").hideHelp();

  const clientCommands = (group: Command) => {
    connectionOptions(group.command("list").description("List clients"))
      .option("--json", "JSON output")
      .action((o) => clientsList(ctx, { ...connFlags(o), json: o.json }));
    connectionOptions(
      group
        .command("bind <client>")
        .description("Choose what a client mirrors (<kind>:<session> or a full id)"),
    )
      .option("--scope <name>", "a scope")
      .addOption(viewOption())
      .option("--project <name>", "one project (its scope, created when missing)")
      .option("--all", "every session")
      .option("--none", "nothing")
      .option("--if-unbound", "only when no binding is recorded yet")
      .action((ref, o) =>
        clientsBind(ctx, ref, {
          ...connFlags(o),
          scope: o.scope,
          view: o.view,
          project: o.project,
          all: o.all,
          none: o.none,
          ifUnbound: o.ifUnbound,
        }),
      );
    connectionOptions(
      group.command("forget <client>").description("Forget a client and its binding"),
    ).action((ref, o) => clientsForget(ctx, ref, connFlags(o)));
  };
  const kinds = DRIVERS.map((m) => m.kind).join(", ");
  /** `daemon`, `status` and `pair` for a client of any kind (`--kind`). */
  const kindCommands = (group: Command) => {
    connectionOptions(
      group.command("daemon").description("Show what a multiplexer session mirrors, as views"),
    )
      .requiredOption("--kind <kind>", `client kind (${kinds})`)
      .option("--session <name>", "multiplexer session (default: the one this runs in)")
      .option("--ensure", "start the daemon in the background unless it runs")
      .option("--once", "sync once and print what changed")
      .action(async (o) => {
        await clientDaemon(ctx, {
          ...connFlags(o),
          kind: o.kind,
          session: o.session,
          ensure: o.ensure,
          once: o.once,
        });
      });
    connectionOptions(group.command("status").description("Which pane shows which session"))
      .requiredOption("--kind <kind>", `client kind (${kinds})`)
      .option("--session <name>", "multiplexer session (default: the one this runs in)")
      .action(async (o) => {
        await clientStatus(ctx, { ...connFlags(o), kind: o.kind, session: o.session });
      });
    pairOptions(
      group.command("pair").description("Pair a multiplexer session with PiFi"),
      "multiplexer session (default: the module's default session)",
    )
      .requiredOption("--kind <kind>", `client kind (${kinds})`)
      .action(async (o) => {
        await clientPair(ctx, o.kind, pairFlags(o));
      });
  };
  const clients = program
    .command("clients")
    .description("Clients: terminal multiplexer sessions, and what each one mirrors");
  clientCommands(clients);
  kindCommands(clients);
  // `pifi client daemon|status|pair` from before 0.47 (module scripts and daemons still run it).
  kindCommands(program.command("client", { hidden: true }));
  clientCommands(
    program
      .command("terminals", { hidden: true })
      .hook("preAction", renamed("terminals", "clients")),
  );

  /** `pifi <kind> ...`: the generic commands for one kind, as `pifi clients ... --kind <kind>`. */
  const kindGroup = (m: DriverModule) => {
    const { kind, noun, defaultSession } = m;
    const group = program
      .command(kind)
      .description(`${kind} client module (the same as pifi clients ... --kind ${kind})`);
    connectionOptions(group.command("daemon").description(`Mirror PiFi into this ${kind} session`))
      .option("--session <name>", `${kind} session (default: the one this runs in)`)
      .option("--ensure", "start the daemon in the background unless it runs")
      .option("--once", "sync once and print what changed")
      .action(async (o) => {
        await clientDaemon(ctx, {
          ...connFlags(o),
          kind,
          session: o.session,
          ensure: o.ensure,
          once: o.once,
        });
      });
    // Older module scripts run `pifi <kind> tui ...` for a view.
    tuiOptions(connectionOptions(group.command("tui [sessionId]", { hidden: true }))).action(
      tuiAction,
    );
    // Older views and herdr resume commands (`pifi-herdr pane <id>`).
    connectionOptions(group.command("pane <sessionId>", { hidden: true }))
      // Older Open once views: a view the daemon leaves alone.
      .addOption(new Option("--view-only-lifecycle").hideHelp())
      .action(async (sessionId, o) => {
        // A mirror's pane is a view the daemon opened; an Open once view is one it leaves alone.
        const viewOnly = o.viewOnlyLifecycle === true;
        await tuiCommand(ctx, sessionId, { ...connFlags(o), auto: !viewOnly, noResume: viewOnly });
      });
    const newCmd = connectionOptions(
      group.command("new").description(`Start or open a session from this ${kind} ${noun}`),
    ).option("--workspace <id>", "the PiFi workspace to offer first");
    const newHere = m.newHere;
    if (newHere) newCmd.option("--here", `open a new ${noun} where you are and start there`);
    newCmd.action(async (o) => {
      if (o.here && newHere) {
        await newHere(ctx);
        return;
      }
      await tuiCommand(ctx, undefined, { ...connFlags(o), workspace: o.workspace });
    });
    connectionOptions(
      group.command("status").description(`Which ${kind} ${noun} shows which session`),
    )
      .option("--session <name>", `${kind} session (default: the one this runs in)`)
      .action(async (o) => {
        await clientStatus(ctx, { ...connFlags(o), kind, session: o.session });
      });
    pairOptions(
      group
        .command("pair")
        .description(`Pair a ${kind} session (default: ${defaultSession}) with PiFi`),
      `${kind} session name (default: ${defaultSession})`,
    ).action(async (o) => {
      await clientPair(ctx, kind, pairFlags(o));
    });
  };
  for (const m of DRIVERS) kindGroup(m);

  /** The scope's own options: name, mode and limits. */
  const scopeFlags = (o: Record<string, any>) => ({
    ...connFlags(o),
    name: o.name,
    mode: o.mode,
    project: o.project,
    host: o.host,
    anyProject: o.anyProject,
    anyHost: o.anyHost,
  });
  /** The GitHub source options; `connKey` names the option that carries the connection or legacy host. */
  const githubFlags = (
    o: Record<string, any>,
    connKey: "githubConnection" | "host",
    create: boolean,
  ) => ({
    githubConnection: o.githubConnection,
    githubHost: connKey === "githubConnection" ? o.githubHost : o.host,
    owner: o.owner,
    repo: o.repo,
    allRepos: o.allRepos,
    also: Array.isArray(o.also) ? o.also : undefined,
    noAlso: o.also === false,
    board: typeof o.board === "string" ? o.board : undefined,
    noBoard: o.board === false,
    statusField: o.statusField,
    onStart: o.onStart,
    onReview: o.onReview,
    follow: o.follow,
    backlog: Array.isArray(o.backlog) ? o.backlog : undefined,
    noBacklog: o.backlog === false,
    priorityField: typeof o.priorityField === "string" ? o.priorityField : undefined,
    noPriorityField: o.priorityField === false,
    writeBack: o.writeBack,
    // On create only the negative forms exist, and commander defaults them to true.
    moveShared: create ? (o.moveShared === false ? false : undefined) : o.moveShared,
    worktrees: create ? (o.worktrees === false ? false : undefined) : o.worktrees,
    enable: o.enable,
    disable: o.disable,
  });
  const githubCreateOptions = (c: Command, connFlag: string) =>
    (connFlag === "--github-connection"
      ? c
          .option(
            "--github-connection <id|account>",
            "GitHub connection id or account (required with --owner)",
          )
          .addOption(new Option("--github-host <host>").hideHelp())
      : c
          .option(`${connFlag} <host>`, "deprecated: use scopes --github-connection")
          .option(
            "--github-connection <id|account>",
            "GitHub connection id or account (required with --owner)",
          )
    )
      .option("--owner <login>", "GitHub organization or user: makes this a GitHub scope")
      .option("--repo <owner/name>", "limit to a repository (repeatable)", collect)
      .option(
        "--also <owner/name>",
        "also include a repository of another owner (repeatable)",
        collect,
      )
      .option("--board <number>", "GitHub Projects board number in the owner")
      .option("--status-field <name>", "board status field (default Status)")
      .option("--on-start <column>", "column once the worktree exists (write-back)")
      .option("--on-review <column>", "column once a pull request is open (write-back)")
      .option(
        "--follow <assigned|board>",
        "which issues to follow: assigned to you (default), or every open issue on the board",
      )
      .option(
        "--backlog <column>",
        "board column whose cards wait until they have a branch (repeatable)",
        collect,
      )
      .option("--priority-field <name>", "single-select board field that ranks issues")
      .option("--write-back", "let PiFi move board cards")
      .option("--no-move-shared", "never move cards assigned to someone else too")
      .option(
        "--no-worktrees",
        "never make a worktree for an issue branch; link the ones you make",
      );
  const githubEditOptions = (c: Command, connFlag: string) =>
    (connFlag === "--github-connection"
      ? c
          .option("--github-connection <id|account>", "GitHub connection id or account")
          .addOption(new Option("--github-host <host>").hideHelp())
      : c
          .option(`${connFlag} <host>`, "deprecated: use scopes --github-connection")
          .option("--github-connection <id|account>", "GitHub connection id or account")
    )
      .option("--owner <login>", "GitHub organization or user")
      .option("--repo <owner/name>", "limit to a repository (repeatable)", collect)
      .option("--all-repos", "remove the repository limit")
      .option(
        "--also <owner/name>",
        "also include a repository of another owner (repeatable)",
        collect,
      )
      .option("--no-also", "remove the repositories of other owners")
      .option("--board <number>", "GitHub Projects board number")
      .option("--no-board", "stop using a board")
      .option("--status-field <name>", "board status field")
      .option("--on-start <column>", "column once the worktree exists")
      .option("--on-review <column>", "column once a pull request is open")
      .option(
        "--follow <assigned|board>",
        "which issues to follow: assigned to you, or every open issue on the board",
      )
      .option(
        "--backlog <column>",
        "board column whose cards wait until they have a branch (repeatable)",
        collect,
      )
      .option("--no-backlog", "track every column")
      .option("--priority-field <name>", "single-select board field that ranks issues")
      .option("--no-priority-field", "stop reading a priority field")
      .option("--write-back", "let PiFi move board cards")
      .option("--no-write-back", "never move board cards")
      .option("--move-shared", "also move cards assigned to someone else too")
      .option("--no-move-shared", "never move cards assigned to someone else too")
      .option("--worktrees", "make a worktree for an issue branch that has none")
      .option("--no-worktrees", "never make a worktree for an issue branch; link the ones you make")
      .option("--enable", "sync the GitHub source")
      .option("--disable", "stop syncing the GitHub source");

  const scopes = program
    .command("scopes")
    .description(
      "Scopes: named parts of your work that clients can mirror, optionally fed by GitHub",
    );
  connectionOptions(scopes.command("list").description("List scopes"))
    .option("--json", "JSON output")
    .action((o) => scopesList(ctx, { ...connFlags(o), json: o.json }));
  githubCreateOptions(
    connectionOptions(scopes.command("create <name>").description("Create a scope"))
      .option("--mode <mode>", "all (matching or pinned) or pinned (pinned only)")
      .option("--project <project>", "limit to a project (repeatable)", collect)
      .option("--host <host>", "limit to a host (repeatable)", collect),
    "--github-connection",
  ).action((name, o) =>
    scopesCreate(ctx, name, { ...scopeFlags(o), ...githubFlags(o, "githubConnection", true) }),
  );
  githubEditOptions(
    connectionOptions(scopes.command("edit <scope>").description("Change a scope"))
      .option("--name <name>", "new name")
      .option("--mode <mode>", "all or pinned")
      .option("--project <project>", "limit to a project (repeatable)", collect)
      .option("--host <host>", "limit to a host (repeatable)", collect)
      .option("--any-project", "remove the project limit")
      .option("--any-host", "remove the host limit"),
    "--github-connection",
  )
    .option("--no-github", "remove the GitHub source; the scope keeps its projects")
    .action((ref, o) =>
      scopesEdit(ctx, ref, {
        ...scopeFlags(o),
        ...githubFlags(o, "githubConnection", false),
        noGithub: o.github === false,
      }),
    );
  connectionOptions(scopes.command("delete <scope>").description("Delete a scope")).action(
    (ref, o) => scopesDelete(ctx, ref, connFlags(o)),
  );
  connectionOptions(scopes.command("pin <scope> <sessionId>").description("Pin a session")).action(
    (ref, id, o) => scopesPin(ctx, ref, id, connFlags(o)),
  );
  connectionOptions(
    scopes.command("unpin <scope> <sessionId>").description("Unpin a session"),
  ).action((ref, id, o) => scopesPin(ctx, ref, id, connFlags(o), true));
  connectionOptions(
    scopes.command("sync <scope>").description("Sync a scope's GitHub source now"),
  ).action((ref, o) => scopesSync(ctx, ref, connFlags(o)));

  // The old names of `scopes`: views (a scope's own options) and trackers (its GitHub source).
  const views = program
    .command("views", { hidden: true })
    .hook("preAction", renamed("views", "scopes"));
  connectionOptions(views.command("list"))
    .option("--json", "JSON output")
    .action((o) => scopesList(ctx, { ...connFlags(o), json: o.json }));
  connectionOptions(views.command("create <name>"))
    .option("--mode <mode>")
    .option("--project <project>", "", collect)
    .option("--host <host>", "", collect)
    .action((name, o) => scopesCreate(ctx, name, scopeFlags(o)));
  connectionOptions(views.command("edit <view>"))
    .option("--name <name>")
    .option("--mode <mode>")
    .option("--project <project>", "", collect)
    .option("--host <host>", "", collect)
    .option("--any-project")
    .option("--any-host")
    .action((ref, o) => scopesEdit(ctx, ref, scopeFlags(o)));
  connectionOptions(views.command("delete <view>")).action((ref, o) =>
    scopesDelete(ctx, ref, connFlags(o)),
  );
  connectionOptions(views.command("pin <view> <sessionId>")).action((ref, id, o) =>
    scopesPin(ctx, ref, id, connFlags(o)),
  );
  connectionOptions(views.command("unpin <view> <sessionId>")).action((ref, id, o) =>
    scopesPin(ctx, ref, id, connFlags(o), true),
  );

  const trackers = program
    .command("trackers", { hidden: true })
    .hook("preAction", renamed("trackers", "scopes"));
  connectionOptions(trackers.command("list"))
    .option("--json", "JSON output")
    .action((o) => scopesList(ctx, { ...connFlags(o), json: o.json, onlySources: true }));
  githubCreateOptions(connectionOptions(trackers.command("create <name>")), "--host").action(
    (name, o) => scopesCreate(ctx, name, { ...connFlags(o), ...githubFlags(o, "host", true) }),
  );
  githubEditOptions(
    connectionOptions(trackers.command("edit <tracker>")).option("--name <name>"),
    "--host",
  ).action((ref, o) =>
    scopesEdit(ctx, ref, { ...connFlags(o), name: o.name, ...githubFlags(o, "host", false) }),
  );
  connectionOptions(trackers.command("delete <tracker>")).action((ref, o) =>
    scopesRemoveSource(ctx, ref, connFlags(o)),
  );
  connectionOptions(trackers.command("sync <tracker>")).action((ref, o) =>
    scopesSync(ctx, ref, connFlags(o)),
  );

  const tasks = program.command("tasks").description("Tasks");
  connectionOptions(tasks.command("create").description("Create a task"))
    .requiredOption("--project <project>", "project id or name")
    .requiredOption("--title <title>", "title")
    .option("--objective <text>", "objective", "")
    .option("--criteria <criterion...>", "acceptance criteria (repeatable)")
    .option("--priority <priority>", "0-3 or Urgent, High, Normal, Low")
    .option("--ready", "create in Ready (authorizes automatic dispatch)")
    .option("--json", "JSON output")
    .action(async (o) => {
      await tasksCreate(ctx, { ...o, ...connFlags(o) });
    });
  connectionOptions(tasks.command("list").description("List tasks"))
    .option(
      "--state <states>",
      "comma-separated states (backlog,ready,in_progress,review,done,canceled)",
    )
    .option("--project <project>", "project id or name")
    .option("--all", "include routine tasks hidden from the board")
    .option("--json", "JSON output")
    .action((o) => tasksList(ctx, { ...o, ...connFlags(o) }));
  connectionOptions(tasks.command("move <taskId> <state>").description("Move a task to a state"))
    .option("--confirm", "confirm moves that need it (e.g. Done without passing checks)")
    .addOption(
      new Option(
        "--on-running <choice>",
        "for a running task: pause automation or stop execution",
      ).choices(["pause", "stop"]),
    )
    .option("--json", "JSON output")
    .action(async (id, state, o) => {
      await tasksMove(ctx, id, state, { ...o, ...connFlags(o) });
    });

  const automations = program.command("automations").description("Automations");
  connectionOptions(automations.command("list").description("List automations"))
    .option("--json", "JSON output")
    .action((o) => automationsList(ctx, { ...connFlags(o), json: o.json }));
  connectionOptions(automations.command("run <automationId>").description("Fire an automation now"))
    .option("--json", "JSON output")
    .action((id, o) => automationsRun(ctx, id, { ...connFlags(o), json: o.json }));
  connectionOptions(
    automations.command("activity").description("What automations took on, across all of them"),
  )
    .option("--since <hours>", "Hours back (default 24)", (v) => Number(v))
    .option("--json", "JSON output")
    .action((o) => automationsActivity(ctx, { ...connFlags(o), json: o.json, since: o.since }));

  const projects = program.command("projects").description("Projects");
  connectionOptions(
    projects
      .command("delivery <project>")
      .description("Show or change how far unattended work may go in a project"),
  )
    .option("--ceiling <level>", "plan, commit, push or pr")
    .option("--base <branch>", "Base branch (default: the checkout's default)")
    .option("--no-base", "Go back to the checkout's default base branch")
    .option("--branch-template <template>", "Branch name for issues ({number}, {slug})")
    .option("--draft", "Open pull requests as drafts")
    .option("--no-draft", "Open pull requests ready for review")
    .option("--preview-url <template>", "Preview URL ({branch}, {slug})")
    .option("--no-preview-url", "Remove the preview URL")
    .option("--refresh-hours <hours>", "Update branches from the base at most this often", (v) =>
      Number.parseInt(v, 10),
    )
    .action((ref, o) =>
      projectsDelivery(ctx, ref, {
        ...connFlags(o),
        ceiling: o.ceiling,
        base: o.base,
        branchTemplate: o.branchTemplate,
        draft: o.draft,
        previewUrl: o.previewUrl,
        refreshHours: o.refreshHours,
      }),
    );

  const workspaces = program.command("workspaces").description("Worktrees");
  connectionOptions(
    workspaces
      .command("remove-landed")
      .description("Remove worktrees whose branch has landed now, skipping the ten-minute wait"),
  )
    .option("--project <name>", "Only this project")
    .option("--json", "JSON output")
    .action((o) =>
      workspacesRemoveLanded(ctx, { ...connFlags(o), project: o.project, json: o.json }),
    );

  const decisions = program
    .command("decisions")
    .description("Decisions waiting for you, from anything that asks");
  connectionOptions(decisions.command("list", { isDefault: true }).description("Open decisions"))
    .option("--json", "JSON output")
    .action((o) => decisionsList(ctx, { ...connFlags(o), json: o.json }));
  connectionOptions(
    decisions
      .command("answer <decisionId> <choice>")
      .description("Answer a decision with one of its choices"),
  )
    .option("--hours <hours>", "For a snooze: how long (default 24)", (v) => Number.parseInt(v, 10))
    .action((id, choice, o) =>
      decisionsAnswer(ctx, id, choice, { ...connFlags(o), hours: o.hours }),
    );

  const config = program
    .command("config")
    .description("Configuration as code (pifi.yaml, env PIFI_CONFIG)");
  config
    .command("check [path]")
    .description("Validate a configuration offline (default: PIFI_CONFIG)")
    .action((path) => configCheck(ctx, path));
  connectionOptions(
    config
      .command("plan [path]")
      .description("What the coordinator would change if it applied this configuration"),
  ).action((path, o) => configPlan(ctx, connFlags(o), path));
  connectionOptions(
    config.command("status").description("What the coordinator has applied"),
  ).action((o) => configStatus(ctx, connFlags(o)));
  connectionOptions(config.command("reload").description("Reload the configuration now")).action(
    (o) => configReload(ctx, connFlags(o)),
  );
  connectionOptions(config.command("export").description("Print the current state as YAML"))
    .option(
      "--kind <kind>",
      "automation, scope, profile, rule, project, host or settings (default: everything)",
    )
    .option("--id <id>", "the id of the thing, or the settings section name")
    .action((o) => configExport(ctx, { ...connFlags(o), kind: o.kind, id: o.id }));

  return program;
}

/** Print a command's error (unless it is silent) and return the process exit code. */
export function reportError(ctx: Ctx, err: unknown): number {
  const e = err as { code?: string; exitCode?: number };
  if (typeof e.code === "string" && e.code.startsWith("commander.")) {
    return e.exitCode ?? 1;
  }
  const { message, code } = describeError(err);
  if (!(err instanceof CliError && err.silent)) ctx.err(`pifi: ${message}`);
  return code;
}

export async function main(
  argv: string[] = process.argv,
  ctx: Ctx = defaultCtx(),
): Promise<number> {
  const program = buildProgram(ctx);
  try {
    await program.parseAsync(argv);
    return 0;
  } catch (err) {
    return reportError(ctx, err);
  }
}

function isEntrypoint(): boolean {
  if (!process.argv[1]) return false;
  try {
    return realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

/**
 * Exit once everything written has reached stdout and stderr: a pipe takes large output in
 * pieces, and `process.exit` drops what is still queued (`pifi sessions list --json | wc -c`).
 */
export function exitAfterDrain(
  code: number,
  out: Pick<NodeJS.WriteStream, "write"> = process.stdout,
  err: Pick<NodeJS.WriteStream, "write"> = process.stderr,
  exit: (code: number) => void = process.exit,
): void {
  // The code holds even if nothing keeps the process alive until the callbacks run.
  if (exit === process.exit) process.exitCode = code;
  let pending = 2;
  const done = () => {
    if (--pending === 0) exit(code);
  };
  // A write's callback runs once it and everything queued before it are flushed.
  out.write("", done);
  err.write("", done);
}

if (isEntrypoint()) {
  main().then(
    (code) => exitAfterDrain(code),
    (err) => {
      process.stderr.write(`pifi: ${describeError(err).message}\n`);
      exitAfterDrain(1);
    },
  );
}
