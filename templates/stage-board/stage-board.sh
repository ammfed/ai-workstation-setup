#!/usr/bin/env bash
# Opens and moves a workflow project's board and phase issues (playbook rule K5). See stage-board.md.
# The phases, their names and their gates come from section 4 of the SKILL.md beside the script, so the script holds
# no phase list to fall behind the playbook. Labels keep the stage-N-name form that rule K5 gives them.
# Needs gh, jq and awk. Every command is safe to run twice. Like the setup scripts, it does not use
# set -e: a failed board step must not stop the phase issues, so failures are counted and reported.

PLAYBOOK="${PLAYBOOK:-$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/SKILL.md}"
STATUSES=("Queued" "In progress" "Waiting for you" "Done")
NAMES=("")
TITLES=("")
GATED=" "
LAST=0

DRY_RUN=0
REPO=""
BUILD=""
FAILED=0
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT

usage() {
  cat <<'EOF'
Usage: stage-board.sh [--dry-run] --repo OWNER/NAME [--build NAME] COMMAND [options]

  open   --goal TEXT --dead-end TEXT --route 1,2,3 [--skip N=REASON]...
                                                           board, map issue, one issue per phase
  move   PHASE STATUS                                      STATUS: Queued, In progress, Waiting for you, Done
  close  PHASE [--comment TEXT]                            close the phase issue, status Done
  reopen PHASE --reason TEXT                               reopen after a loop-back, status In progress
  new-round                                                retire the finished round, so open files new phases

Every command but new-round also refreshes the map issue's position, next step and phase list.

--build gives one of several builds in a repository its own phase issues, map and board. Every command for that
build takes the same NAME: lowercase letters, digits and hyphens, at most 30.

--dry-run prints each change it would make and makes none.
EOF
}

say() { printf '%s\n' "$*"; }
fail() { printf 'FAILED: %s\n' "$*" >&2; FAILED=$((FAILED + 1)); }

# Reads run in a dry run too; writes only print.
gh_read() { gh "$@"; }
gh_write() {
  if [ "$DRY_RUN" = 1 ]; then
    printf 'would run: gh %s\n' "$*" >&2
    return 0
  fi
  gh "$@"
}

# Every name a command finds things by comes from here or from scope_names, so builds in one repository never meet.
slug() { printf '%sstage-%s-%s' "${BUILD:+$BUILD-}" "$1" "${NAMES[$1]}"; }
scope_names() {
  ROUND_LABEL="${BUILD:+$BUILD-workflow}"
  ROUND_LABEL="${ROUND_LABEL:-workflow-stage}"
  MAP_TITLE="${BUILD:+$BUILD: project map}"
  MAP_TITLE="${MAP_TITLE:-Project map}"
  BOARD_TITLE="$(basename "$REPO") ${BUILD:+$BUILD }workflow"
  OWNER="${REPO%%/*}"
}
is_gated() { case "$GATED" in *" $1 "*) return 0 ;; esac; return 1; }

# The rows of the phase table in section 4, header first, as number|name|header|value|header|value... The table's
# first column is either "N. Name" or a number followed by a Name column.
phase_table() {
  awk -F ' *[|] *' '
    /^## / { in4 = ($0 ~ /^## 4\./) }
    !in4 { next }
    /^\| (Phase|#) \|/ && !n { n = NF; split($0, head, FS); next }
    n && /^\| [0-9]/ {
      if (split($2, first, /\. /) == 2) { num = first[1]; name = first[2]; from = 3 } else { num = $2; name = $3; from = 4 }
      line = num "|" name
      for (i = from; i < NF; i++) line = line "|" head[i] "|" $i
      print line
    }
  ' "$PLAYBOOK"
}

load_phases() {
  local num name rest
  while IFS='|' read -r num name rest; do
    TITLES[num]="$name"
    NAMES[num]="$(printf '%s' "$name" | tr 'A-Z ' 'a-z-')"
    case "$rest" in *'(gate'*) GATED="$GATED$num " ;; esac
    LAST="$num"
  done < <(phase_table)
  [ "$LAST" -gt 0 ] || { fail "no phase table in section 4 of $PLAYBOOK"; return 1; }
}

is_phase() { [[ "$1" =~ ^[1-9]$ ]] && [ "$1" -le "$LAST" ]; }

# The checklist lines of a heading such as "Every phase" or "1. Start".
checklist() {
  awk -v h="#### $1 checklist" '
    $0 == h { on = 1; next }
    on && /^#{1,4} / { exit }
    on && /^- \[ \] / { print }
  ' "$PLAYBOOK"
}

version() { sed -n 's/^# Workflow playbook \([0-9][0-9a-z.]*\)$/\1/p' "$PLAYBOOK"; }

stage_body() {
  local n="$1" i
  local -a row
  IFS='|' read -ra row < <(phase_table | awk -F '|' -v n="$n" '$1 == n')
  {
    printf 'Phase %s of the project, from workflow playbook %s. This issue is an overview only. Decisions stay on cards, and private material stays on the owner'"'"'s computer.\n\n' "$n" "$(version)"
    for ((i = 2; i + 1 < ${#row[@]}; i += 2)); do printf '**%s.** %s\n\n' "${row[i]}" "${row[i + 1]}"; done
    printf '## Checklist\n\nRecord each line as run or not run, with the reason for each line not run (rule L8).\n\n'
    checklist "Every phase"
    checklist "$n. ${TITLES[$n]}"
  }
}

is_num() { [[ "$1" =~ ^[0-9]+$ ]]; }

# Fails when the read fails. An empty answer from a failed read must never look like "no issue yet".
issue_number() { # label -> number of the issue carrying it, or empty
  local json
  json="$(gh_read issue list --repo "$REPO" --state all --label "$1" --limit 5 --json number)" || return 1
  printf '%s' "$json" | jq -r '.[0].number // empty'
}

map_number() {
  local json
  json="$(gh_read issue list --repo "$REPO" --state all --search "\"$MAP_TITLE\" in:title" --limit 100 --json number,title)" || return 1
  printf '%s' "$json" | jq -r --arg t "$MAP_TITLE" '[.[] | select(.title == $t)][0].number // empty'
}

issue_id() { gh_read api "repos/$REPO/issues/$1" | jq -r '.id'; }

ensure_label() { # name color description
  gh_write label create "$1" --repo "$REPO" --color "$2" --description "$3" --force >/dev/null || fail "label $1"
}

create_issue() { # title bodyfile labels key -> number (a placeholder in a dry run)
  local url
  if [ "$DRY_RUN" = 1 ]; then
    printf 'would run: gh issue create --repo %s --title %s --label %s\n' "$REPO" "$1" "$3" >&2
    printf 'new-%s\n' "$4"
    return 0
  fi
  url="$(gh issue create --repo "$REPO" --title "$1" --body-file "$2" --label "$3")" || return 1
  printf '%s\n' "${url##*/}"
}

ensure_sub_issue() { # parent child
  local cid json
  if is_num "$1" && is_num "$2"; then
    json="$(gh_read api "repos/$REPO/issues/$1/sub_issues")" || { fail "read sub-issues of $1"; return 1; }
    if printf '%s' "$json" | jq -e --argjson c "$2" 'any(.[]; .number == $c)' >/dev/null; then return 0; fi
    cid="$(issue_id "$2")"
  else
    cid="<id of $2>"
  fi
  gh_write api -X POST "repos/$REPO/issues/$1/sub_issues" -F "sub_issue_id=$cid" >/dev/null || fail "sub-issue $2 under $1"
}

ensure_blocked_by() { # issue blocker
  local bid json
  if is_num "$1" && is_num "$2"; then
    json="$(gh_read api "repos/$REPO/issues/$1/dependencies/blocked_by")" || { fail "read blockers of $1"; return 1; }
    if printf '%s' "$json" | jq -e --argjson c "$2" 'any(.[]; .number == $c)' >/dev/null; then return 0; fi
    bid="$(issue_id "$2")"
  else
    bid="<id of $2>"
  fi
  gh_write api -X POST "repos/$REPO/issues/$1/dependencies/blocked_by" -F "issue_id=$bid" >/dev/null || fail "blocked-by $2 on $1"
}

# ---- the board ----

OWNER=""; PROJECT=""; PROJECT_ID=""

find_board() {
  local json
  json="$(gh_read project list --owner "$OWNER" --format json --limit 100)" || return 1
  PROJECT="$(printf '%s' "$json" | jq -r --arg t "$BOARD_TITLE" '[.projects[] | select(.title == $t)][0].number // empty')"
  PROJECT_ID="$(printf '%s' "$json" | jq -r --arg t "$BOARD_TITLE" '[.projects[] | select(.title == $t)][0].id // empty')"
}

ensure_board() {
  find_board || return 1
  if [ -z "$PROJECT" ]; then
    if [ "$DRY_RUN" = 1 ]; then
      printf 'would run: gh project create --owner %s --title %s\n' "$OWNER" "$BOARD_TITLE" >&2
      PROJECT="new"; PROJECT_ID="new"
    else
      gh project create --owner "$OWNER" --title "$BOARD_TITLE" --format json >/dev/null || return 1
      find_board || return 1
    fi
  fi
  gh_write project link "$PROJECT" --owner "$OWNER" --repo "$REPO" >/dev/null || return 1
  ensure_status_options || return 1
  ensure_board_view || return 1
}

# A project opens as a table. The overview the owner asked for is a board of columns by Status.
ensure_board_view() {
  local views query
  if [ "$PROJECT" = "new" ]; then
    printf 'would create the board view "Stages" on the new project\n' >&2
    return 0
  fi
  query="$(jq -n --arg p "$PROJECT_ID" '{query: "query($p:ID!){node(id:$p){... on ProjectV2{views(first:20){nodes{name layout verticalGroupByFields(first:5){nodes{... on ProjectV2FieldCommon{name}}}}}}}}", variables: {p: $p}}')"
  views="$(printf '%s' "$query" | gh api graphql --input -)" || return 1
  # Columns grouped by anything but Status would hide the four workflow states.
  if printf '%s' "$views" | jq -e 'any(.data.node.views.nodes[]; .layout == "BOARD_LAYOUT" and any(.verticalGroupByFields.nodes[]?; .name == "Status"))' >/dev/null; then return 0; fi
  if [ "$DRY_RUN" = 1 ]; then printf 'would create the board view "Stages"\n' >&2; return 0; fi
  jq -n --arg p "$PROJECT_ID" '{query: "mutation($p:ID!){createProjectV2View(input:{projectId:$p,name:\"Stages\",layout:BOARD_LAYOUT}){projectV2View{id}}}", variables: {p: $p}}' | gh api graphql --input - >/dev/null
}

status_field() { gh_read project field-list "$PROJECT" --owner "$OWNER" --format json | jq -c '[.fields[] | select(.name == "Status")][0]'; }

ensure_status_options() {
  local field have want payload
  [ -n "$PROJECT" ] || return 0
  if [ "$PROJECT" = "new" ]; then printf 'would set the Status options to: %s\n' "${STATUSES[*]}" >&2; return 0; fi
  field="$(status_field)" || return 1
  have="$(printf '%s' "$field" | jq -c '[.options[].name]')"
  want="$(printf '%s\n' "${STATUSES[@]}" | jq -R . | jq -sc .)"
  [ "$have" = "$want" ] && return 0
  payload="$(jq -n --arg id "$(printf '%s' "$field" | jq -r .id)" --argjson names "$want" '{
    query: "mutation($f:ID!,$o:[ProjectV2SingleSelectFieldOptionInput!]){updateProjectV2Field(input:{fieldId:$f,singleSelectOptions:$o}){clientMutationId}}",
    variables: {f: $id, o: [$names[] | {name: ., color: "GRAY", description: ""}]}}')"
  if [ "$DRY_RUN" = 1 ]; then printf 'would set the Status options to: %s\n' "${STATUSES[*]}" >&2; return 0; fi
  printf '%s' "$payload" | gh api graphql --input - >/dev/null
}

add_to_board() { # issue number
  [ -n "$PROJECT" ] || return 0
  gh_write project item-add "$PROJECT" --owner "$OWNER" --url "https://github.com/$REPO/issues/$1" >/dev/null || fail "board item for #$1"
}

set_status() { # issue number, status name
  local field fid oid items iid
  [ -n "$PROJECT" ] || { fail "no board to move #$1"; return 1; }
  if [ "$PROJECT" = "new" ] || ! is_num "$1"; then printf 'would set #%s to: %s\n' "$1" "$2" >&2; return 0; fi
  field="$(status_field)" || { fail "status field"; return 1; }
  fid="$(printf '%s' "$field" | jq -r .id)"
  oid="$(printf '%s' "$field" | jq -r --arg s "$2" '[.options[] | select(.name == $s)][0].id // empty')"
  [ -n "$oid" ] || { fail "status $2 is not an option on the board"; return 1; }
  items="$(gh_read project item-list "$PROJECT" --owner "$OWNER" --format json --limit 200)" || { fail "read the board items for #$1"; return 1; }
  iid="$(printf '%s' "$items" | jq -r --argjson n "$1" '[.items[] | select(.content.number == $n)][0].id // empty')"
  if [ -z "$iid" ]; then add_to_board "$1"; items="$(gh_read project item-list "$PROJECT" --owner "$OWNER" --format json --limit 200)" || { fail "read the board items for #$1"; return 1; }; iid="$(printf '%s' "$items" | jq -r --argjson n "$1" '[.items[] | select(.content.number == $n)][0].id // empty')"; fi
  if [ -z "$iid" ] && [ "$DRY_RUN" = 1 ]; then printf 'would set #%s to: %s\n' "$1" "$2" >&2; return 0; fi
  [ -n "$iid" ] || { fail "item for #$1 not on the board"; return 1; }
  gh_write project item-edit --id "$iid" --project-id "$PROJECT_ID" --field-id "$fid" --single-select-option-id "$oid" >/dev/null || { fail "status of #$1"; return 1; }
}

# ---- the map issue ----

# Position, next step and the phase list, read from the phase issues so every command can refresh them.
position_block() { # route as 1,2,7,8
  local json slugs n
  slugs="$(for ((n = 1; n <= LAST; n++)); do slug "$n"; printf '\n'; done | jq -R . | jq -sc .)"
  json="$(gh_read issue list --repo "$REPO" --state all --label "$ROUND_LABEL" --limit 100 --json number,title,state,labels)" || return 1
  printf '%s' "$json" | jq -r --arg route "$1" --argjson slugs "$slugs" --arg standing "${TITLES[$LAST]}" '
    ($route | split(",") | map(tonumber)) as $route
    | ($slugs | length) as $last
    | [.[] | (first(.labels[].name | . as $label | $slugs | index($label) // empty) // empty) as $i
         | select(($i + 1) | IN($route[]))
         | {n: ($i + 1), number, title, state}] | sort_by(.n) as $s
    | ([$s[] | select(.state == "OPEN" and .n != $last)] | first) as $cur
    | ([$s[] | select(.n > ($cur.n // 99))] | first) as $next
    | "<!-- position -->",
      "**Where the work is.** " + (if $cur then $cur.title else "Every phase before " + $standing + " is done." end),
      "**Next step.** " + (if $next then $next.title elif $cur then "Finish this phase. No phase follows it on the route." else $standing + " runs after each merge." end),
      "",
      "**Phases.**",
      "",
      ($s[] | "- [" + (if .state == "CLOSED" then "x" else " " end) + "] " + .title + " #" + (.number | tostring)),
      "<!-- /position -->"'
}

replace_block() { # start marker, end marker, new block file (markers included), input file -> stdout
  if grep -qF "$1" "$4"; then
    awk -v s="$1" -v e="$2" -v f="$3" 'index($0, s) { while ((getline l < f) > 0) print l; skip = 1; next } index($0, e) { skip = 0; next } !skip { print }' "$4"
  else
    cat "$4"; printf '\n'; cat "$3"
  fi
}

# Rewrites the managed block (goal, route, dead end, skipped phases) when a file for it is given, and always the
# position block. Everything else in the map body is left as it is, so a second open changes nothing.
refresh_map() { # [managed block file]
  local mapnum body block route
  if [ "$DRY_RUN" = 1 ]; then printf 'would refresh the map issue: goal, route, where the work is, next step, phase list\n' >&2; return 0; fi
  mapnum="$(map_number)" || { fail "read the map issue"; return 1; }
  [ -n "$mapnum" ] || { fail "no map issue in $REPO"; return 1; }
  body="$(gh_read issue view "$mapnum" --repo "$REPO" --json body | jq -r .body)" || { fail "read the map body"; return 1; }
  printf '%s\n' "$body" >"$TMP/map-base.md"
  if [ -n "${1:-}" ]; then
    replace_block '<!-- managed -->' '<!-- /managed -->' "$1" "$TMP/map-base.md" >"$TMP/map-step.md"
    mv "$TMP/map-step.md" "$TMP/map-base.md"
  fi
  route="$(sed -n 's/.*<!-- route \([0-9,]*\) -->.*/\1/p' "$TMP/map-base.md" | head -1)"
  [ -n "$route" ] || { fail "the map names no route"; return 1; }
  block="$(position_block "$route")" || { fail "read the phase issues"; return 1; }
  printf '%s\n' "$block" >"$TMP/block.md"
  replace_block '<!-- position -->' '<!-- /position -->' "$TMP/block.md" "$TMP/map-base.md" >"$TMP/map-new.md"
  if [ "$(cat "$TMP/map-new.md")" != "$body" ]; then
    gh issue edit "$mapnum" --repo "$REPO" --body-file "$TMP/map-new.md" >/dev/null || fail "update the map issue"
  fi
}

# ---- commands ----

cmd_open() {
  local goal="" deadend="" route="" skips=() n s labels prev="" num mapnum stages=()
  while [ $# -gt 0 ]; do
    case "$1" in
      --goal) goal="$2"; shift 2 ;;
      --dead-end) deadend="$2"; shift 2 ;;
      --route) route="$2"; shift 2 ;;
      --skip) skips+=("$2"); shift 2 ;;
      *) say "unknown option: $1"; usage; return 2 ;;
    esac
  done
  [ -n "$goal" ] && [ -n "$deadend" ] && [ -n "$route" ] || { usage; return 2; }
  IFS=',' read -ra stages <<<"$route"
  for n in "${stages[@]}"; do is_phase "$n" || { say "bad phase in route: $n"; return 2; }; done

  ensure_label "$ROUND_LABEL" 1D76DB "A phase of a workflow project"
  ensure_label gate B60205 "A phase that ends in the owner's approval"
  for n in "${stages[@]}"; do ensure_label "$(slug "$n")" 5319E7 "Phase $n: ${TITLES[$n]}"; done

  ensure_board || fail "board (does gh have the project scope? run: gh auth refresh -h github.com -s project)"

  # Phase issues first, so the map can list them.
  # Indexed by phase number, since bash 3.2 has no associative arrays.
  num_of=()
  for n in "${stages[@]}"; do
    if ! num="$(issue_number "$(slug "$n")")"; then fail "read the issue of phase $n"; continue; fi
    if [ -z "$num" ]; then
      stage_body "$n" >"$TMP/stage-$n.md"
      labels="$ROUND_LABEL,$(slug "$n")"; is_gated "$n" && labels="$labels,gate"
      num="$(create_issue "${BUILD:+$BUILD: }Phase $n: ${TITLES[$n]}" "$TMP/stage-$n.md" "$labels" "$n")" || { fail "issue for phase $n"; continue; }
      if [ "$DRY_RUN" = 1 ]; then say "would file phase $n"; else say "filed phase $n as #$num"; fi
    else
      say "phase $n exists as #$num"
    fi
    num_of[n]="$num"
  done

  {
    printf '<!-- managed -->\n**Goal.** %s\n\n**Route.** ' "$goal"
    for n in "${stages[@]}"; do printf '%s. %s  ' "$n" "${TITLES[$n]}"; done
    printf '\n<!-- route %s -->\n' "$route"
    printf '\n**What would make this a dead end.** %s\n\n**Skipped phases.**\n' "$deadend"
    if [ ${#skips[@]} -eq 0 ]; then printf 'None.\n'; else for s in "${skips[@]}"; do printf -- '- Phase %s: %s\n' "${s%%=*}" "${s#*=}"; done; fi
    printf '<!-- /managed -->\n'
    printf '\n<!-- position -->\n<!-- /position -->\n'
    printf '\nThis map and the phase issues are an overview only. Decisions stay on cards. Private material stays on the owner'"'"'s computer.\n'
  } >"$TMP/map.md"
  # Only the managed and position blocks are rewritten later; text the owner or a skill adds around them stays.
  sed -n '/<!-- managed -->/,/<!-- \/managed -->/p' "$TMP/map.md" >"$TMP/managed.md"
  if ! mapnum="$(map_number)"; then fail "read the map issue"; return 1; fi
  if [ -z "$mapnum" ]; then
    mapnum="$(create_issue "$MAP_TITLE" "$TMP/map.md" "$ROUND_LABEL" map)" || { fail "map issue"; return 1; }
    if [ "$DRY_RUN" = 1 ]; then say "would file the map"; else say "filed the map as #$mapnum"; fi
  else
    say "the map exists as #$mapnum"
  fi

  prev=""
  for n in "${stages[@]}"; do
    num="${num_of[$n]}"
    if [ -n "$num" ] && [ -n "$mapnum" ]; then
      ensure_sub_issue "$mapnum" "$num"
      if [ -n "$prev" ]; then ensure_blocked_by "$num" "$prev"; fi
      add_to_board "$num"
    fi
    prev="$num"
  done
  if [ -n "$mapnum" ]; then add_to_board "$mapnum"; fi
  for n in "${stages[@]}"; do
    if [ -n "${num_of[$n]}" ]; then set_status_if_new "${num_of[$n]}"; fi
  done
  refresh_map "$TMP/managed.md"
  return 0
}

# A fresh item has no status; an existing one keeps the status it has.
set_status_if_new() {
  local items cur
  [ -n "$PROJECT" ] || return 0
  if [ "$PROJECT" = "new" ] || ! is_num "$1"; then set_status "$1" Queued; return 0; fi
  items="$(gh_read project item-list "$PROJECT" --owner "$OWNER" --format json --limit 200)" || { fail "read the board items for #$1"; return 1; }
  cur="$(printf '%s' "$items" | jq -r --argjson n "$1" '[.items[] | select(.content.number == $n)][0].status // empty')"
  if [ -z "$cur" ]; then set_status "$1" Queued; fi
}

stage_issue() { # phase number -> issue number, or fail
  local num
  is_phase "$1" || { fail "there is no phase $1"; return 1; }
  num="$(issue_number "$(slug "$1")")" || { fail "read the issue of phase $1"; return 1; }
  [ -n "$num" ] || { fail "no issue for phase $1 in $REPO"; return 1; }
  printf '%s\n' "$num"
}

issue_state() { # number -> OPEN or CLOSED, failing when the read fails
  local json
  json="$(gh_read issue view "$1" --repo "$REPO" --json state)" || return 1
  printf '%s' "$json" | jq -r .state
}

cmd_move() {
  local num state
  [ $# -eq 2 ] || { usage; return 2; }
  # The issue decides Done and loop-back state (rule K5), so close and reopen own those two moves.
  if [ "$2" = "Done" ]; then say "use close to set Done: the issue closes with it"; return 2; fi
  find_board; num="$(stage_issue "$1")" || return 1
  state="$(issue_state "$num")" || { fail "read #$num"; return 1; }
  if [ "$state" = "CLOSED" ]; then say "phase $1 (#$num) is closed: use reopen to move it again"; return 2; fi
  set_status "$num" "$2" || return 1
  say "phase $1 (#$num) is now: $2"
  refresh_map
}

cmd_close() {
  local stage="${1:-}" comment="" num state
  shift
  [ "${1:-}" = "--comment" ] && { comment="$2"; shift 2; }
  [ -n "$stage" ] && [ $# -eq 0 ] || { usage; return 2; }
  find_board; num="$(stage_issue "$stage")" || return 1
  state="$(issue_state "$num")" || { fail "read #$num"; return 1; }
  if [ "$state" != "CLOSED" ]; then
    if [ -n "$comment" ]; then gh_write issue close "$num" --repo "$REPO" --comment "$comment" >/dev/null; else gh_write issue close "$num" --repo "$REPO" >/dev/null; fi || { fail "close #$num"; return 1; }
  fi
  set_status "$num" Done || return 1
  say "phase $stage (#$num) is closed and Done"
  refresh_map
}

cmd_reopen() {
  local stage="${1:-}" reason="" num state
  shift
  [ "${1:-}" = "--reason" ] && { reason="$2"; shift 2; }
  [ -n "$stage" ] && [ -n "$reason" ] && [ $# -eq 0 ] || { usage; return 2; }
  find_board; num="$(stage_issue "$stage")" || return 1
  state="$(issue_state "$num")" || { fail "read #$num"; return 1; }
  if [ "$state" = "CLOSED" ]; then
    gh_write issue reopen "$num" --repo "$REPO" --comment "Reopened by a loop-back: $reason" >/dev/null || { fail "reopen #$num"; return 1; }
  fi
  set_status "$num" "In progress" || return 1
  say "phase $stage (#$num) is open again: In progress"
  refresh_map
}

# A finished round keeps its issues but loses its labels, which is how open and every move find a phase. The last
# phase of the playbook is a standing item across rounds, so it keeps them. Any other stage label counts, so a round
# filed under an earlier version of the playbook retires too once its issues are closed.
cmd_new_round() {
  local json unfinished num labels standing
  [ $# -eq 0 ] || { usage; return 2; }
  standing="$(slug "$LAST")"
  json="$(gh_read issue list --repo "$REPO" --state all --label "$ROUND_LABEL" --limit 100 --json number,state,labels)" || { fail "read the phase issues"; return 1; }
  unfinished="$(printf '%s' "$json" | jq -r --arg s "$standing" --arg p "^${BUILD:+$BUILD-}stage-[0-9]-" '[.[] | select(.state == "OPEN" and any(.labels[].name; test($p) and . != $s)) | "#\(.number)"] | join(" ")')"
  if [ -n "$unfinished" ]; then say "the round is not finished, close these first: $unfinished"; return 2; fi
  while read -r num labels; do
    [ -n "$num" ] || continue
    gh_write issue edit "$num" --repo "$REPO" --remove-label "$labels" >/dev/null || { fail "retire #$num"; continue; }
    if [ "$DRY_RUN" = 1 ]; then say "would retire #$num"; else say "retired #$num"; fi
  done < <(printf '%s' "$json" | jq -r --arg s "$standing" --arg p "^${BUILD:+$BUILD-}stage-[0-9]-" --arg r "$ROUND_LABEL" '.[] | first(.labels[].name | select(test($p) and . != $s)) as $stage | "\(.number) \($r),\($stage)"')
}

while [ $# -gt 0 ]; do
  case "$1" in
    --dry-run) DRY_RUN=1; shift ;;
    --repo) REPO="$2"; shift 2 ;;
    --build)
      # An empty or missing name must not fall through to the unnamed board.
      [[ "${2:-}" =~ ^[a-z0-9]([a-z0-9-]{0,28}[a-z0-9])?$ ]] || { say "bad build name: ${2:-}"; usage; exit 2; }
      BUILD="$2"; shift 2 ;;
    open|move|close|reopen|new-round) break ;;
    -h|--help) usage; exit 0 ;;
    *) say "unknown option: $1"; usage; exit 2 ;;
  esac
done
[ -n "$REPO" ] && [ $# -gt 0 ] || { usage; exit 2; }
command="$1"; shift
scope_names
load_phases || exit 1
case "$command" in
  open) cmd_open "$@" ;;
  move) cmd_move "$@" ;;
  close) cmd_close "$@" ;;
  reopen) cmd_reopen "$@" ;;
  new-round) cmd_new_round "$@" ;;
esac
status=$?
[ "$status" -ne 0 ] && FAILED=$((FAILED + 1))
if [ "$FAILED" -gt 0 ]; then say "done with $FAILED failed step(s)"; exit 1; fi
exit 0
