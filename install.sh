#!/usr/bin/env bash
set -euo pipefail
unset CDPATH

usage() {
  cat <<'EOF'
Usage: ./install.sh [TARGET_REPO] [--dry-run]

Installs project-scoped DFWSC Stack gates into TARGET_REPO (default: the current directory).
Only files inside TARGET_REPO are written; global client configuration is never changed.

Options:
  --dry-run   Show planned changes without writing files
  -h, --help  Show this help
EOF
}

fail() {
  echo "install.sh: $*" >&2
  exit 1
}

target_arg=""
target_set=0
dry_run=0
while [ "$#" -gt 0 ]; do
  case "$1" in
    -h|--help)
      usage
      exit 0
      ;;
    --dry-run)
      dry_run=1
      shift
      ;;
    --)
      shift
      while [ "$#" -gt 0 ]; do
        if [ -n "$target_arg" ]; then
          echo "install.sh: too many arguments" >&2
          usage >&2
          exit 2
        fi
        target_arg="$1"
        target_set=1
        shift
      done
      ;;
    -*)
      echo "install.sh: unknown option: $1" >&2
      usage >&2
      exit 2
      ;;
    *)
      if [ -n "$target_arg" ]; then
        echo "install.sh: too many arguments (target already set to $target_arg)" >&2
        usage >&2
        exit 2
      fi
      target_arg="$1"
      target_set=1
      shift
      ;;
  esac
done

if [ "$target_set" -eq 0 ]; then
  target_arg="$PWD"
elif [ -z "$target_arg" ]; then
  fail "target repository path must not be empty"
fi

if [ ! -e "$target_arg" ] || [ ! -d "$target_arg" ]; then
  fail "target does not exist or is not a directory: $target_arg"
fi
target_real="$(cd -P -- "$target_arg" && pwd -P)"

command -v git >/dev/null 2>&1 || fail "git is required but was not found on PATH."
inside_work_tree="$(git -C "$target_real" rev-parse --is-inside-work-tree 2>/dev/null || true)"
if [ "$inside_work_tree" != "true" ]; then
  fail "target is not a git repository: $target_real"
fi
repo_root_raw="$(git -C "$target_real" rev-parse --show-toplevel 2>/dev/null || true)"
if [ -z "$repo_root_raw" ]; then
  fail "target is not a git repository: $target_real"
fi
repo_root="$(cd -P -- "$repo_root_raw" && pwd -P)"
if [ "$repo_root" != "$target_real" ]; then
  fail "target must be the repository root, not a subdirectory (repository root: $repo_root)"
fi

# Resolve the stack root from this script's own location, following symlinks.
source_path="${BASH_SOURCE[0]}"
while [ -L "$source_path" ]; do
  source_parent="${source_path%/*}"
  if [ "$source_parent" = "$source_path" ]; then
    source_parent="."
  elif [ -z "$source_parent" ]; then
    source_parent="/"
  fi
  source_dir="$(cd -P -- "$source_parent" && pwd)"
  source_path="$(readlink "$source_path")"
  case "$source_path" in
    /*) ;;
    *) source_path="$source_dir/$source_path" ;;
  esac
done
source_parent="${source_path%/*}"
if [ "$source_parent" = "$source_path" ]; then
  source_parent="."
elif [ -z "$source_parent" ]; then
  source_parent="/"
fi
stack_dir="$(cd -P -- "$source_parent" && pwd)"

command -v node >/dev/null 2>&1 || fail "Node.js is required but 'node' was not found on PATH."
cli="$stack_dir/bin/dfwsc-stack.mjs"
package_json="$stack_dir/package.json"
if [ ! -f "$package_json" ]; then
  fail "could not locate dfwsc-stack package.json next to this script: $stack_dir"
fi
if [ ! -f "$cli" ]; then
  fail "could not locate dfwsc-stack CLI: $cli"
fi

engines_node=""
while IFS= read -r line; do
  case "$line" in
    *'"node"'*)
      engines_node="${line#*\"node\"}"
      engines_node="${engines_node#*:}"
      engines_node="${engines_node#*\"}"
      engines_node="${engines_node%%\"*}"
      break
      ;;
  esac
done < "$package_json"

required_major=0
required_minor=0
required_patch=0
if [ -n "$engines_node" ]; then
  if ! [[ "$engines_node" =~ ^[[:space:]]*(\>=)?[[:space:]]*[v=^~]*([0-9]+)(\.([0-9]+))?(\.([0-9]+))? ]]; then
    fail "unsupported engines.node value in package.json: $engines_node"
  fi
  required_major="${BASH_REMATCH[2]}"
  required_minor="${BASH_REMATCH[4]:-0}"
  required_patch="${BASH_REMATCH[6]:-0}"
fi

node_raw="$(node --version 2>/dev/null || true)"
node_version="${node_raw#v}"
node_version="${node_version%%[-+]*}"
if ! [[ "$node_version" =~ ^([0-9]+)\.([0-9]+)\.([0-9]+) ]]; then
  fail "could not determine Node.js version from 'node --version' (got '$node_raw')"
fi
node_major="${BASH_REMATCH[1]}"
node_minor="${BASH_REMATCH[2]}"
node_patch="${BASH_REMATCH[3]}"
if (( node_major < required_major
  || (node_major == required_major && node_minor < required_minor)
  || (node_major == required_major && node_minor == required_minor && node_patch < required_patch) )); then
  fail "Node.js ${engines_node} is required by package.json engines.node, but found $node_raw"
fi

init_args=(init --target "$target_real")
if [ "$dry_run" -eq 1 ]; then
  init_args+=(--dry-run)
fi

if ! node "$cli" "${init_args[@]}"; then
  fail "init failed for $target_real"
fi

if [ "$dry_run" -eq 1 ]; then
  echo "Dry run complete: no files were written. Re-run without --dry-run to activate gates in $target_real (launch omp from the repository root)."
  exit 0
fi

if ! node "$cli" doctor --target "$target_real"; then
  fail "post-install doctor check failed for $target_real"
fi

echo "Gates are active only in $target_real. Launch omp from the repository root so project .omp assets are discovered."
