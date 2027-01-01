# One Verification module for Join Guard and Onboarding

Date: 2026-12-31
Status: approved 2027-01-01

## Purpose

Wolfstar has two modules that hold a member who joins. The Join Guard (wolfstar#298) stops the accounts its rules
match and sends them to a checkpoint page. The Onboarding (wolfstar#418) gives every member stages to pass. They were
built apart and know nothing of each other: `guildMemberAddJoinGuard` and `guildMemberAddOnboarding` both run on a
join, each with its own switch, log channel, posted message, roles, time limit, table of waiting members and queue
of requests from the website. A member a rule stopped can wait in both at once, with two links to the same
`/verify/<guild>` page and two timers that may each kick them.

The owner wants one module. Success: a server has one switch, one page of settings and one posted message; a member
who joins is in one flow with one state, and no member can wait in two places.

The other bots agree with the shape. RaidProtect, Security, YAGPDB, Double Counter and Flamey each have one
verification module, and RaidProtect's selector (always, only suspicious, only in a raid) is what Wolfstar already
has in three pieces: the Onboarding, the rules of the Join Guard and the rule of the Anti-Raid.

## Decisions taken with the owner

- **One data model** (option B below), not only one face on two models. The tables of both modules are replaced.
- **The bot and the website change together.** The dashboard and the `/verify` page of wolfstar.rocks read these
  tables, so this document ends with the brief for the site.
- **Tickets and modmail are not Wolfstar's.** They belong to another bot of the WolfStar Network. Nothing here
  prepares for them.

## Goals, non-goals, anti-goals

Goals:

- One module, named **Verification** (my call: it is what Flamey, Wick, Security and RaidProtect call it, the page
  is already `/verify`, the command that lets a member in is already `/verify`, and "Onboarding" is also the name
  of a feature of Discord, which a stage waits for).
- One row per member and stay. It says where the member is, so two flows cannot hold the same member.
- Everything both modules do today still works: the rules with their roles, alerts, direct message, kick and ban;
  the trust check of the checkpoint page; the Button, Emoji, Question and Captcha stages; the allow list; the
  shared ban list; the queue of the dashboard; the Anti-Raid rule.
- The data of the servers that use either module is carried over.

Non-goals:

- New features. The research of 2026-12-31 lists some that fit this module (a rule on Discord's spammer flag, a
  reminder before the time limit, a "Why do I need to verify?" button). They come after, each on its own.
- A new look for the checkpoint page or for the panel.
- Renaming `JoinGuardSharedBan`. It outlives the guilds, the honeypot writes it too, and its name is not shown.

Anti-goals:

- A member who waits when the release is deployed must not be kicked early, let in unverified, or left waiting
  with nothing that lets them in or removes them.
- A posted verification message must not stop working.
- No compatibility layer that reads the old tables after the release. The old code goes.

## Constraints

- The tables are controlled by the contract (`projects/database/src/contract.prisma`), which wolfstar.rocks emits
  from its `vendor/wolfstar` submodule. A table the site reads cannot go before the site stops reading it.
- A hand-written migration must leave the schema as the contract says, or `db migrate` rolls it back. It is tried
  on a local Postgres loaded with `legacy/schema.sql` before it merges (AGENTS.md, **Migrations**).
- The dashboard writes the settings, the rules and the stages in the database itself. The bot learns of it from
  `guild_settings_update` and reads its own copy again after 10 seconds at most.
- The join of a raid reaches several processes. The lock of a member is per member, never per guild.
- A new module switch goes on the modules page of the settings menu, and the site is told
  (`OWN_TABLE_MODULE_SWITCHES`).
- Open pull requests that add a migration from the same `db` ref are planned again after this one merges.

## Approaches

**A. One face, two models.** One switch, one command, one posted message and an orchestrator that runs the rules,
then the checkpoint, then the stages. The tables stay. It is the cheapest, and it removes the double link. It keeps
two tables of waiting members, two queues and two timers, with code that keeps them in step: the bug it fixes can
come back.

**B. One model.** The checkpoint is a kind of stage. One table of members, one queue, one timer. It costs a
migration that copies data and a release of the bot and the site together. The double flow cannot be written any
more. **The owner picked this one.**

**C. Make the two wait for each other.** The Onboarding starts once the checkpoint lets the member in. Two modules
stay, so it is not what was asked. Dropped.

## How it works

### The flow of a join

1. The Anti-Raid counts the join (`trackAntiRaidJoin`), as today.
2. A member of the allow list (an allowed user, or a holder of an allowed role, the sticky roles included) is
   left alone: no rule runs and no stage starts. _My call:_ today the allow list only skips the rules; skipping the
   stages too is what "allowed" means in one module, and it lets a server exempt a returning member.
3. The rules run, as `planJoinGuardActions` combines them today. A ban or a kick ends the flow with a case. The
   roles, alerts and direct message of the rules are done as today. A rule that sent to the checkpoint now
   **flags** the member (`verify` on the rule, the column `send_to_checkpoint` renamed). The rule of the raid mode
   flags too.
4. The stages that apply to the member are picked: the enabled ones whose **audience** is `Everyone`, plus the ones
   whose audience is `Flagged` when the member is flagged. They run in `position` order.
5. With no stage that applies, the member is in. A flagged member with no `Flagged` stage is reported to the log, as
   `checkpointOff` is today.
6. Otherwise the member gets one row, `Waiting`, with the first stage. A flagged member also gets the pending role
   when the server has one.

The pending role and the verified role are for flagged members only, as today (_my call_): an unflagged member never
gets either, so a pending role that hides the channel of the posted message does not lock everybody out, and no
server sees its roles given to more members than before. A server that wants a role for everybody uses the role of
a stage.

### Stages

A stage is what `GuildOnboardingStage` is today, with two changes:

- **`audience`**: `Everyone` or `Flagged`. The stages of the Onboarding become `Everyone`.
- **A fifth challenge, `Trust`**: the checkpoint page (the trust score, with the captcha and the linked accounts
  the settings ask for, and the shared ban list). A guild has one `Trust` stage at most. The checkpoint of the Join
  Guard becomes a `Trust` stage with the audience `Flagged`, first in the order.

The time limit of a stage goes from a minute to a week (the two ranges of today joined), `0` for none. A `Trust`
stage that fails takes `Kick` or `None`, the others also `Timeout`, as today. The limit stays at 5 stages for the
servers that have 5 today, so the limit becomes 6 (5 and the `Trust` one).

A stage keeps its `trigger` (`Join` or `NativeOnboarding`) and the role it gives when passed.

### One row per member

`VerificationMember` says where a member is in their current stay:

- who and where (`guildId`, `userId`), `status` (`Waiting`, `Verified`, `Failed`, `Kicked`, `Banned`, `Left`) and
  `resolution` (`Rule`, `Stages`, `TimeLimit`, `Attempts`, `Moderator`);
- the stage they are in (`stageId`, `stageName`, `attempts`, `stageStartedAt`, `expiresAt`);
- why they were flagged, when they were (`flagged`, `ruleId`, `ruleName`, and the signals the rule saw);
- what the trust page measured (`trust`, `linkedAccounts`), the moderator and the case.

A partial unique index keeps one `Waiting` row per member and guild, as `JoinGuardCheckpoint` has today. That
index is what makes a second flow impossible.

Passing a stage gives its role, then moves the row to the next stage that applies, or resolves it as `Verified`:
the verified role is given before the pending one is taken, and taken back when that fails, as
`admitJoinGuardMember` does today. A stage that was deleted or disabled under a waiting member is skipped the same
way.

A member who fails a stage whose action is `None` or `Timeout` stays in the server: the row is `Failed`, and
pressing the button of the posted message starts that stage again in a new row. A kick or a ban resolves the row
and the member joins again as a new stay. The "rows of this stay" logic of `selectCurrentStay` goes: the one
`Waiting` row is the stay.

One scheduled task, `verificationTimeLimit`, replaces `joinGuardCheckpointTimeout` and `onboardingTimeLimit`. The
job reads the row again under the lock and acts only while it still waits on the same stage, and it throws when
Discord refuses so it is tried again. When the time of a flagged member runs out, one who lost the pending role, or
who got the verified one, was let in by hand: the row is resolved as `Verified` by a moderator and no role is changed.
The check is for those members only, since the others never had the pending role, and only the job makes it: a mute, a
change of the setting, or a stage that gives the verified role moves those roles too.

### The cases outside a join

- **A member with no row presses the button** (they joined before the module was on, or while the bot was down):
  the `Everyone` stages start for them, as the Onboarding does today. A member whose latest row is `Verified` is
  told they are in.
- **A stage that waits for Discord's onboarding**: the row is `Waiting` on that stage with no `stageStartedAt` and
  no deadline, so the flag, the rule and the signals are kept. The time limit starts when the member completes
  Discord's onboarding.
- **A moderator lets a member in** (`/verify`, `Verify` of the dashboard queue): the whole row is resolved as
  `Verified`, not only the stage it is on. The roles of the stages that were left are given, with the verified role
  for a flagged member, since a server may give its access with them (_my call_: today the command only passes the
  checkpoint, and the stages of the Onboarding are still to pass). A member with no row gets the same roles and a
  `Verified` row.
- **The module is off**: nothing starts and nobody is removed. The time limit job does nothing, and turning the
  module on schedules the waiting members again, as `resumeOnboardingTimeLimits` does today. Letting a member in
  still works, from the page and by a moderator. This is the Onboarding's behaviour; the Join Guard's timeout kicks
  today whatever its switch says, which goes.

One lock per member, `verification:<guildId>:<userId>`, around every change of a row.

### What the server configures

The settings are one group, `verification.*`, in one table, `GuildVerification`:

| Setting                                                                                                      | From                                                              |
| ------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------- |
| `verification.enabled`                                                                                       | on when either module was, see **What the migration copies**      |
| `verification.log-channel`                                                                                   | the log channel of the Join Guard, else the one of the Onboarding |
| `verification.pending-role`, `verification.verified-role`                                                    | the Join Guard                                                    |
| `verification.direct-message`, `verification.direct-message-content`                                         | the Join Guard                                                    |
| `verification.minimum-trust`, `verification.captcha`, `verification.connections`, `verification.shared-bans` | the Join Guard, read by the `Trust` stage                         |
| `verification.allowed-users`, `verification.allowed-roles`                                                   | the Join Guard                                                    |

`join-guard.checkpoint` and `join-guard.checkpoint-timeout` go: they are the `Trust` stage, enabled or not, and its
time limit. The `joinGuardTimeout` serializer goes with them.

The posted message (`channelId`, `messageId`) and the `revision` are columns the bot writes, not settings, as in
`GuildOnboarding` today. The revision still guards every write of the stages and of the message, from the panel and
from the dashboard, with the same `UPDATE … WHERE revision = $read`. The rules stay outside it, since only the
dashboard edits them.

There is one posted message. Its button is the one of the Onboarding: it shows the member the stage they are in,
and for a `Captcha` or a `Trust` stage it answers with the link to `/verify/<guild>`.

### Commands

- The module is a page of `/settings server`, as the other modules are. Its `Stages and message` entry opens the
  panel in an ephemeral message: the one `/settings onboarding` had, with the stages, the message and the switch, plus what `/joinguard show` shows: the rules to read, the counts of the week and what
  keeps the module from working.
- `/verify user:` lets a member in by hand, see **The cases outside a join**.
- `/joinguard` and `/settings onboarding` go. The rules are still edited on the dashboard only.

### The website asks the bot

One table, `VerificationRequest`, and one channel, `NOTIFY verification_request, '<id>'`. Its kinds are `Trust`
(the page measured the member, with `trust` and `linkedAccounts`), `Captcha` (the member passed the captcha of a
`Captcha` stage), `Verify` and `Kick` (a moderator, from the queue) and `PostMessage`. Every request of a member
names the row it read (`memberRowId`) and the stage, and the bot refuses one whose row moved on (`stale`). The
lease, the sweep and the `<code>: <detail>` errors are the ones of today on the shared `RequestQueue`; the failure
codes of the two modules are joined in one list, which is a contract with the site.

### What stays as it is

- The conditions of a rule, `planJoinGuardActions`, the cases, the checks before a kick or a ban, the shared ban
  list, the direct message of a rule.
- The challenges: the emoji buttons that follow from the row and the attempt, the question modal, Turnstile.
- The Anti-Raid. Its rule flags instead of sending to the checkpoint. It needs the Verification on and a `Flagged`
  stage to hold members, which `/antiraid show` and the log of the start say where they name the checkpoint today.
  Today it holds members with the Join Guard off; the migration turns the Verification on for those servers, so
  they see no change.
- The log entries, in one channel. The text of each stays.

## Data

New, all controlled by the contract:

- `GuildVerification`: the settings above, a child of `Modules`.
- `GuildVerificationRule`: `GuildJoinGuardRule` with `verify` for `send_to_checkpoint`.
- `GuildVerificationStage`: `GuildOnboardingStage` with `audience`, and `Trust` in its challenge enum.
- `VerificationMember`: above.
- `VerificationRequest`: above.

Kept: `JoinGuardSharedBan`.

Dropped, in a second migration (see the rollout): `GuildJoinGuard`, `GuildJoinGuardRule`, `JoinGuardCheckpoint`,
`JoinGuardRequest`, `GuildOnboarding`, `GuildOnboardingStage`, `OnboardingVerification`, `OnboardingRequest`, and
their enums.

Each new table with an ID of a guild cascades from `Guild`, so the guild cleanup takes it
(`projects/database/tests/settings/removals`).

### What the migration copies

One migration, planned for the DDL and finished by hand with `rawSql` for the copy:

- **Settings**: one `GuildVerification` row per guild that has a row in either old table, by the table above.
  The posted message is the one of the Onboarding when it has one, else the one of the Join Guard.
- **The switch**: on when the Join Guard was on, or the Onboarding was, or the Anti-Raid is on and
  `join-guard.checkpoint` was. **The half that was off stays off**, so no server gets rules or stages it had turned
  off: the rules are copied disabled when the Join Guard was off, and the stages when the Onboarding was. When the
  merged module ends up off, both keep what they had, since switching it on would otherwise let in everyone who waits.
- **Rules**: every row, with its ID, so the queue keeps naming them.
- **Stages**: every Onboarding stage as `Everyone`, with its ID. For a guild whose `join-guard.checkpoint` was on, a
  `Trust` stage, `Flagged`, enabled, at position 0 with the others moved by one: time limit `checkpoint_timeout`,
  failure `Kick` (`None` when the timeout was 0), no attempts limit that matters.
- **Members**, one row each, by what they are in when the migration runs:
    - the latest `JoinGuardCheckpoint` row of a member is carried, a `Waiting` one on the `Trust` stage with its
      `expiresAt`. One with no deadline gets the limit of the stage, counted from the migration. It wins over the
      Onboarding rows of the same member, who starts the next stage once they pass the `Trust` one;
    - a member who waits on an Onboarding stage is `Waiting` on it, with their attempts and the time they started;
    - a member whose Onboarding rows are passed is `Waiting` on the first enabled stage they did not pass, **without a
      deadline**, when that stage existed when they passed the others. Nobody told them about it, so a deadline from
      the migration could kick a member who was in the server for months. A stage added later does not hold them:
      they are `Verified`;
    - a member who passed every enabled stage is `Verified`, and one whose latest row failed is `Failed`, or `Kicked`
      when the stage kicks. The latest row is carried whatever its age, so the button knows who is in already.
- **Requests**: none. A request that is not done when the migration runs is refused by the site's own timeout, and
  the member presses again.

The rows of the Onboarding are split into stays first. The bot marked who left only when they waited, so a stage that was
passed and comes up again starts a new stay too. The Onboarding row of the same join as a checkpoint row is written after
it, and one of an earlier join is left out.

The bot of before runs until the new one is up, so it may hold members after the copy. The first `clientReady` has them
wait in the verification (`fetchUncopiedVerificationMembers`, the last day only), and it goes with the old tables.

The jobs of the queue are not in the database. On the first `clientReady` after the release, the bot schedules a
`verificationTimeLimit` job for every `Waiting` row with a deadline (what `syncOnboardingTimeLimits` does today),
and removes the jobs of the two old tasks. A deadline that passed while the release was deployed is acted on then.

## Rollout

1. **Database and bot** in one pull request on the bot's repository: the contract, the migration that creates and
   copies, the module, the removal of the two old ones. The old tables are still in the contract and nothing
   writes them.
2. **Site** in a pull request on wolfstar.rocks that takes the new contract, built against the branch of 1 before
   either merges.
3. Both merge and deploy the same hour: the bot first, since its start applies the migration, then the site.
   Between the two, the dashboard pages of the two old modules show what the old tables had and the `/verify` page
   cannot let a member in. This window is the cost of option B.
4. **A second migration**, once the site is live and a server was seen to verify a member: the old models leave the
   contract and their tables are dropped. Until then the old data is there to compare or to go back to.

A posted Onboarding message keeps its button: the new interaction handler answers its custom ID. A posted Join
Guard button is a link to `/verify/<guild>`, which stays.

A settings file exported before the release has `join-guard.*` keys: an import reads them as the `verification.*`
ones, as `upgradeRemovedRuleType` upgrades an old rule type, and leaves out the two that are gone.

## Site brief

For the pull request on wolfstar.rocks:

- **Dashboard**: one module page, _Verification_, in place of _Join Guard_ and _Onboarding_: the settings, the
  rules (the editor of today, `verify` for "send to checkpoint"), the stages (the editor of today, with the
  audience and the `Trust` challenge, one per guild), the message, the allow list and the queue (the
  `VerificationMember` rows, the flagged ones first).
- **Modules**: one switch, `verificationEnabled`, in `OWN_TABLE_MODULE_SWITCHES`, for the two of today.
- **`/verify/<guild>`**: it reads the one `Waiting` row of the member and shows its stage: the trust check for a
  `Trust` stage, the captcha for a `Captcha` one, and for the others a line that says to press the button in the
  server. `GET /api/verify/:guild` answers one shape, in place of the Join Guard page with an `onboarding` part.
- **Requests**: `POST` inserts a `VerificationRequest` and notifies `verification_request`; the two request routes
  become one.
- **Shared code**: the validation of a stage and of a rule moves with the storage (`validateOnboardingStage`
  under its new name), and the failure codes are one list.

## Left to the builder

- The names of the functions and files. The bot's code moves to one directory, `lib/verification/`, with the pure
  parts (`conditions`, `plan`, `flow`, `readiness`) kept pure.
- The exact columns and enum values, as long as the contract says what this document says.
- The module emoji: `module_join_guard` is uploaded to the three applications already, and can stand for the
  module until a `module_verification` one is drawn.
- The keys of the locales. The texts of today are moved, not rewritten; `en-US` only, Tolgee does the rest.
- How the panel lays out the rules summary within the 40 components of a message.
- AGENTS.md: the two notes become one, and the notes that name the Join Guard (Anti-Raid, Modules, Cache) follow.

## Risks to try before building on them

- **The migration on real data.** Load a copy of staging, run it, and compare the counts of waiting members, rules
  and stages before and after.
- **A contract that keeps tables nothing uses.** Step 1 leaves the eight old models in the contract. Check that
  `db migrate` accepts the result and that step 4 plans only `DROP`s.
- **The window of the rollout.** Measure it on staging: the bot's start with the migration, then the site's
  deploy.
- **A member in both flows at the release.** Write the case as a test of the copy: a `Waiting` checkpoint row and a
  `Waiting` stage row of the same member become one row.
