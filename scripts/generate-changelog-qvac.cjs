#!/usr/bin/env node

/**
 * Qvac (generic) changelog generator
 *
 * Generates changelog from merged PRs since the latest package tag,
 * scoped to a specific package path. Use for non-SDK-pod packages.
 *
 * CLI Usage:
 *   node scripts/generate-changelog-qvac.cjs --package=<name>
 *   node scripts/generate-changelog-qvac.cjs --package=<name> --base-commit=abc123 --base-version=0.5.0
 *
 * Programmatic Usage:
 *   const { generateChangelog } = require("./scripts/generate-changelog-qvac.cjs");
 *   const result = await generateChangelog({ packageName: "sdk" });
 */

const fs = require("fs");
const path = require("path");
const { execSync } = require("child_process");
const {
  getPackageDir,
  getChangelogScanDirs,
  getHistoryScopes,
  getPreviousTag,
  getNpmName,
} = require("./sdk/package-paths.cjs");

/**
 * Execute git command
 * @param {string} command
 * @returns {string}
 */
function git(command) {
  try {
    return execSync(`git ${command}`, { encoding: "utf8" }).trim();
  } catch (error) {
    console.error(`Git command failed: git ${command}`);
    throw error;
  }
}

/**
 * Get the root directory of the git repository
 * @returns {string}
 */
function getRepoRoot() {
  return git("rev-parse --show-toplevel");
}

/**
 * Get GitHub API token from environment or GitHub CLI
 * @returns {string|null}
 */
function getGitHubToken() {
  const envToken = process.env.GITHUB_TOKEN || process.env.GH_TOKEN;
  if (envToken) {
    return envToken;
  }

  try {
    const ghToken = execSync("gh auth token", {
      encoding: "utf8",
      stdio: ["pipe", "pipe", "pipe"],
    }).trim();

    if (ghToken && ghToken.length > 0) {
      console.log("ℹ️  Using GitHub CLI (gh) authentication\n");
      return ghToken;
    }
  } catch (error) {
    // gh CLI not installed or not authenticated
  }

  return null;
}

/**
 * Find the latest tag for a package.
 *
 * In "minor" mode, returns the latest x.y.0 tag — the correct base for
 * minor/major releases where patches ship on separate release branches.
 * In "patch" mode, returns the absolute latest tag (current behavior).
 *
 * @param {string} packageName - e.g., "sdk"
 * @param {"minor"|"patch"} releaseType - which tag lineage to follow
 * @returns {string|null} - e.g., "sdk-v0.8.0" or null
 */
function getLatestTag(packageName, releaseType = "minor", currentVersion = null) {
  // A renamed package starts from its last release under the old name.
  return (
    getLatestTagWithPrefix(packageName, releaseType, currentVersion) ||
    getPreviousTag(packageName)
  );
}

function compareVersions(a, b) {
  const pa = a.split(".").map(Number);
  const pb = b.split(".").map(Number);
  for (let i = 0; i < 3; i++) {
    if ((pa[i] || 0) !== (pb[i] || 0)) return (pa[i] || 0) - (pb[i] || 0);
  }
  return 0;
}

function getLatestTagWithPrefix(packageName, releaseType, currentVersion = null) {
  try {
    const tags = git(`tag --list "${packageName}-v*" --sort=-v:refname`);
    if (!tags) return null;

    // Tags of this version or later exist when a release is cut behind
    // current, or regenerated after it shipped; they cannot be its base.
    const allTags = tags
      .split("\n")
      .map((t) => t.trim())
      .filter(Boolean)
      .filter((t) => {
        if (!currentVersion) return true;
        const v = extractVersionFromTag(t);
        return v && compareVersions(v, currentVersion) < 0;
      });
    if (allTags.length === 0) return null;

    if (releaseType === "minor") {
      const minorTags = allTags.filter((t) => t.match(/-v\d+\.\d+\.0$/));
      return minorTags[0] || allTags[0] || null;
    }

    return allTags[0] || null;
  } catch (error) {
    return null;
  }
}

/**
 * Auto-detect release type from a semver version string.
 * If the patch component is 0 (e.g. "0.9.0"), it's a minor release.
 * Otherwise (e.g. "0.8.3"), it's a patch release.
 * @param {string} version - e.g., "0.9.0"
 * @returns {"minor"|"patch"}
 */
function detectReleaseType(version) {
  const parts = version.split(".");
  const patch = parseInt(parts[2] || "0", 10);
  return patch === 0 ? "minor" : "patch";
}

/**
 * Extract version string from a tag
 * @param {string} tag - e.g., "sdk-v1.2.3"
 * @returns {string|null} - e.g., "1.2.3"
 */
function extractVersionFromTag(tag) {
  if (!tag) return null;
  const match = tag.match(/-v(\d+\.\d+\.\d+)$/);
  return match ? match[1] : null;
}

/**
 * Resolve the base reference (commit/tag) for changelog generation
 * @param {string} packageName
 * @param {string|null} baseCommit - CLI override
 * @param {"minor"|"patch"} releaseType
 * @returns {string|null}
 */
function resolveBaseRef(packageName, baseCommit, releaseType = "minor", currentVersion = null) {
  if (baseCommit) {
    return baseCommit;
  }
  return getLatestTag(packageName, releaseType, currentVersion);
}

/**
 * The commit npm records for a published version (`gitHead`), fetched into
 * the clone when missing. Release branches are not merged into main, so this
 * commit is usually not an ancestor of HEAD.
 * @param {string[]} npmNames - names to try in order
 * @param {string} version
 * @returns {string|null}
 */
function getPublishedCommit(npmNames, version) {
  for (const name of npmNames) {
    let sha;
    try {
      sha = execSync(`npm view ${name}@${version} gitHead`, {
        encoding: "utf8",
        stdio: ["pipe", "pipe", "pipe"],
      }).trim();
    } catch (error) {
      continue;
    }
    if (!/^[0-9a-f]{40}$/.test(sha)) continue;
    try {
      git(`rev-parse --verify --quiet ${sha}^{commit}`);
    } catch (error) {
      for (const remote of ["upstream", "origin"]) {
        try {
          git(`fetch ${remote} ${sha}`);
          break;
        } catch (fetchError) {
          // Try the next remote.
        }
      }
    }
    return sha;
  }
  return null;
}

/**
 * PR numbers that earlier versions' notes already list, so a fix
 * cherry-picked onto an earlier release branch is not listed again.
 * @param {string} packagePath
 * @param {string} version - versions below this one count
 * @returns {Set<number>}
 */
function getReleasedPRNumbers(packagePath, version) {
  const dir = path.join(getRepoRoot(), packagePath, "changelog");
  if (!fs.existsSync(dir)) return new Set();
  const released = new Set();
  for (const entry of fs.readdirSync(dir)) {
    if (!/^\d+\.\d+\.\d+$/.test(entry) || compareVersions(entry, version) >= 0) continue;
    const file = path.join(dir, entry, "CHANGELOG.md");
    if (!fs.existsSync(file)) continue;
    const text = fs.readFileSync(file, "utf8");
    for (const m of text.matchAll(/\/pull\/(\d+)/g)) released.add(Number(m[1]));
  }
  return released;
}

/**
 * Extract PR number from a commit subject.
 * Prefer trailing `(#123)` / `Merge pull request #123`; last `#N` otherwise.
 *
 * @param {string} line
 * @returns {number|null}
 */
function extractPRNumberFromSubject(line) {
  const trailingSquash = line.match(/\(#(\d+)\)\s*$/);
  if (trailingSquash) {
    return parseInt(trailingSquash[1], 10);
  }

  const mergeRequest = line.match(/Merge pull request #(\d+)/i);
  if (mergeRequest) {
    return parseInt(mergeRequest[1], 10);
  }

  const matches = [...line.matchAll(/#(\d+)/g)];
  if (matches.length === 0) {
    return null;
  }

  // Last resort: last #N on the line (closer to GitHub's squash trailer).
  return parseInt(matches[matches.length - 1][1], 10);
}

/**
 * Get PR numbers from path-scoped commits.
 * Searches all commits (not just merges) because squash-merged PRs
 * have only one parent but still contain "#123" in the commit message.
 * @param {string|null} baseRef - Tag, commit SHA, or null for all commits
 * @param {string|string[]} packagePaths - e.g., "packages/sdk" or
 *   ["packages/sdk", "packages/inference"]
 * @param {string} [range] - git log revisions; defaults to baseRef..HEAD
 * @returns {number[]}
 */
function getPRNumbers(baseRef, packagePaths, range) {
  try {
    range = range || (baseRef ? `${baseRef}..HEAD` : "HEAD");
    const paths = Array.isArray(packagePaths) ? packagePaths : [packagePaths];
    // Use :(top) pathspec to resolve from repo root regardless of CWD.
    // Multiple pathspecs union: a commit touching any of them is included.
    const pathspecs = paths.map((p) => `":(top)${p}"`).join(" ");
    const commits = git(
      `log ${range} --oneline -- ${pathspecs}`,
    );

    if (!commits) {
      return [];
    }

    const prNumbers = [];
    const lines = commits.split("\n");

    for (const line of lines) {
      const prNumber = extractPRNumberFromSubject(line);
      if (prNumber !== null) {
        prNumbers.push(prNumber);
      }
    }

    return [...new Set(prNumbers)].sort((a, b) => a - b);
  } catch (error) {
    return [];
  }
}

/**
 * Fetch PR metadata from GitHub API
 * @param {string} repo - Format: "owner/repo"
 * @param {number} prNumber
 * @param {string|null} token
 * @returns {Promise<{title: string, body: string, number: number}>}
 */
async function fetchPRMetadata(repo, prNumber, token) {
  const url = `https://api.github.com/repos/${repo}/pulls/${prNumber}`;
  const headers = {
    Accept: "application/vnd.github.v3+json",
    "User-Agent": "changelog-generator",
  };

  if (token) {
    headers["Authorization"] = token.startsWith("ghp_")
      ? `Bearer ${token}`
      : `token ${token}`;
  }

  const response = await fetch(url, { headers });

  if (!response.ok) {
    let errorDetails = `${response.status}: ${response.statusText}`;

    if (response.status === 401) {
      errorDetails += " - Invalid or expired token";
    } else if (response.status === 403) {
      errorDetails += token
        ? " - Token doesn't have access to this repository (needs 'repo' scope for private repos)"
        : " - Authentication required for private repositories. Set GITHUB_TOKEN or GH_TOKEN environment variable";
    } else if (response.status === 404) {
      errorDetails += " - PR not found (wrong repository or PR number)";
    }

    throw new Error(`GitHub API returned ${errorDetails}`);
  }

  const data = await response.json();
  return {
    title: data.title,
    body: data.body || "",
    number: data.number,
  };
}

/**
 * Get package.json version from a package directory
 * Resolves from git repo root to work regardless of CWD.
 * @param {string} packagePath - e.g., "packages/sdk"
 * @returns {string}
 */
function getPackageVersion(packagePath) {
  try {
    const repoRoot = getRepoRoot();
    const pkgJsonPath = path.join(repoRoot, packagePath, "package.json");
    const content = fs.readFileSync(pkgJsonPath, "utf8");
    const pkg = JSON.parse(content);
    return pkg.version;
  } catch (error) {
    console.error(`Failed to get version from ${packagePath}/package.json`);
    throw error;
  }
}

/**
 * Get GitHub repo slug (owner/name) from git remote.
 * Tries "upstream" first (fork workflow), falls back to "origin".
 * @returns {string|null} - e.g., "tetherto/qvac"
 */
function getRepoFromRemote() {
  for (const remote of ["upstream", "origin"]) {
    try {
      const url = git(`remote get-url ${remote}`);
      // Match SSH (git@github.com:owner/repo.git) or HTTPS (https://github.com/owner/repo.git)
      const match = url.match(/github\.com[/:]([^/]+\/[^/.]+)/);
      if (match) return match[1];
    } catch (error) {
      // Remote doesn't exist, try next
    }
  }
  return null;
}

/**
 * Generate a basic changelog markdown (non-SDK-specific)
 * @param {string} version
 * @param {Array<{number: number, title: string, body: string, url: string}>} prs
 * @returns {string}
 */
function generateBasicChangelog(version, prs) {
  let changelog = `# Changelog v${version}\n\n`;
  changelog += `Release Date: ${new Date().toISOString().split("T")[0]}\n\n`;
  changelog += `## Changes\n\n`;

  for (const pr of prs) {
    changelog += `- ${pr.title} ([#${pr.number}](${pr.url}))\n`;
  }

  return changelog;
}

/**
 * Parse CLI arguments
 * @param {string[]} argv
 * @returns {Record<string, string>}
 */
function parseArgs(argv) {
  const params = {};
  for (const arg of argv) {
    const [key, ...valueParts] = arg.split("=");
    const value = valueParts.join("=");
    params[key.replace(/^--/, "")] = value;
  }
  return params;
}

/**
 * Main programmatic entry point
 * @param {object} options
 * @param {string} options.packageName - e.g., "sdk"
 * @param {string} [options.baseCommit] - Override tag lookup with a commit SHA
 * @param {string} [options.baseVersion] - Version label for display
 * @param {"minor"|"patch"} [options.releaseType] - Overrides auto-detection from package.json version
 * @param {boolean} [options.dryRun] - If true, don't write files
 * @returns {Promise<{packageName: string, baseRef: string|null, baseVersion: string|null, version: string, prs: Array}>}
 */
/**
 * Fail-stop if the clone is shallow or baseRef is not an ancestor of HEAD.
 *
 * @param {string} baseRef
 */
function assertChangelogHistoryReady(baseRef, requireAncestor = true) {
  let isShallow;
  try {
    isShallow = git("rev-parse --is-shallow-repository");
  } catch (error) {
    throw new Error(
      "Unable to determine whether the repository is shallow.",
    );
  }

  if (isShallow === "true") {
    throw new Error(
      "Shallow clone: run `git fetch --unshallow` (or re-clone without " +
        "--depth), then re-run.",
    );
  }

  try {
    git(`rev-parse --verify ${baseRef}^{commit}`);
  } catch (error) {
    throw new Error(
      `Base reference '${baseRef}' does not resolve to a commit.`,
    );
  }

  if (!requireAncestor) return;

  try {
    execSync(`git merge-base --is-ancestor ${baseRef} HEAD`, {
      encoding: "utf8",
      stdio: ["pipe", "pipe", "pipe"],
    });
  } catch (error) {
    throw new Error(
      `Base reference '${baseRef}' is not an ancestor of HEAD. ` +
        "Check out the release tip (or package tag) before generating.",
    );
  }
}

async function generateChangelog(options) {
  const { packageName, baseCommit, baseVersion, dryRun } = options;
  const packagePath = getPackageDir(packageName);

  // Verify git repo
  try {
    git("rev-parse --git-dir");
  } catch (error) {
    throw new Error("Not a git repository");
  }

  // Fetch tags — try upstream first (fork workflow), then origin
  console.log("📥 Fetching tags...");
  let tagsFetched = false;
  for (const remote of ["upstream", "origin"]) {
    try {
      git(`fetch ${remote} --tags`);
      tagsFetched = true;
      break;
    } catch (error) {
      // Remote doesn't exist or unreachable, try next
    }
  }
  if (!tagsFetched) {
    console.warn("⚠️  Failed to fetch tags from any remote, using local tags");
  }

  // Get current version from package.json
  const version = getPackageVersion(packagePath);

  // Determine release type: explicit override > auto-detect from version
  const releaseType = options.releaseType || detectReleaseType(version);
  console.log(`📦 Current version: ${version} (${releaseType} release)`);

  // Resolve base reference
  const tagRef = baseCommit
    ? null
    : resolveBaseRef(packageName, null, releaseType, version);
  const resolvedBaseVersion =
    baseVersion || extractVersionFromTag(baseCommit || tagRef) || null;

  // With options.fromPublished, the base is the commit the previous version
  // was published from, so work merged to main while that release branch was
  // open counts here, and fixes cherry-picked onto it do not.
  let baseRef = baseCommit || tagRef;
  let releasedPRs = new Set();
  let fromPublished = false;
  if (!baseCommit && options.fromPublished && resolvedBaseVersion) {
    const npmNames = [getNpmName(packageName)];
    const previousTag = getPreviousTag(packageName);
    if (previousTag && previousTag === tagRef) {
      npmNames.push(`@qvac/${previousTag.replace(/-v\d+\.\d+\.\d+$/, "")}`);
    }
    const published = getPublishedCommit(npmNames, resolvedBaseVersion);
    if (!published) {
      throw new Error(
        `Cannot resolve the published commit of ${npmNames.join(" or ")}@${resolvedBaseVersion} ` +
          "(npm view <pkg>@<version> gitHead). Pass --base-version for the version this release supersedes.",
      );
    }
    baseRef = published;
    releasedPRs = getReleasedPRNumbers(packagePath, version);
    fromPublished = true;
  }

  if (!baseRef) {
    throw new Error(
      `No tags found for ${packageName} and no --base-commit provided.\n` +
        `For initial release, use: --base-commit=<sha> --base-version=<version>`,
    );
  }

  assertChangelogHistoryReady(baseRef, !fromPublished);

  console.log(`📌 Base reference: ${baseRef}`);
  if (resolvedBaseVersion) {
    console.log(`📌 Base version: ${resolvedBaseVersion}`);
  }
  console.log("");

  // Get PR numbers scoped to the package's changelog scan dirs. For sdk this
  // also covers packages/inference, whose engine ships out of the sdk package.
  console.log("🔍 Finding merged PRs...");
  const prNumbers = [
    ...new Set(
      getHistoryScopes(packageName, baseRef, {
        dirs: getChangelogScanDirs(packageName),
      }).flatMap((scope) =>
        getPRNumbers(
          baseRef,
          scope.dirs,
          // Quoted, since cmd.exe strips a bare ^.
          scope.revs.map((rev) => `"${rev}"`).join(" "),
        ),
      ),
    ),
  ]
    .filter((n) => !releasedPRs.has(n))
    .sort((a, b) => a - b);

  if (releasedPRs.size > 0) {
    console.log(
      `  Skipping PRs earlier versions' notes already list (${releasedPRs.size})`,
    );
  }

  if (prNumbers.length === 0) {
    console.log("No PRs found to generate changelog");
    return {
      packageName,
      baseRef,
      baseVersion: resolvedBaseVersion,
      version,
      prs: [],
    };
  }

  console.log(
    `  Found ${prNumbers.length} PRs: ${prNumbers.join(", ")}\n`,
  );

  // Resolve repo from git remote
  const repo = getRepoFromRemote();
  if (!repo) {
    throw new Error(
      "Could not determine GitHub repo from git remotes. Ensure 'upstream' or 'origin' points to GitHub.",
    );
  }

  // Get GitHub token
  const token = getGitHubToken();
  if (!token) {
    console.warn("⚠️  No GitHub token found.");
    console.warn(
      "    For private repositories, authenticate with one of these methods:",
    );
    console.warn(
      "    1. Install and authenticate with GitHub CLI: gh auth login",
    );
    console.warn(
      "    2. Set environment variable: export GITHUB_TOKEN=your_token",
    );
    console.warn(
      "    3. Create token at: https://github.com/settings/tokens (needs 'repo' scope)\n",
    );
  }

  console.log(`📁 Repository: ${repo}\n`);

  // Fetch PR metadata
  console.log("📡 Fetching PR metadata...");
  const prs = [];

  for (const prNumber of prNumbers) {
    try {
      console.log(`  Fetching PR #${prNumber}...`);
      const pr = await fetchPRMetadata(repo, prNumber, token);
      prs.push({
        number: pr.number,
        title: pr.title,
        body: pr.body,
        url: `https://github.com/${repo}/pull/${pr.number}`,
      });
    } catch (error) {
      if (error.message.includes("404")) {
        console.warn(`  ⚠️  PR #${prNumber} not found in ${repo} (404)`);
      } else if (error.message.includes("403")) {
        console.error(
          `  ❌ Failed to fetch PR #${prNumber}: ${error.message}`,
        );
        console.error(
          "      This is a private repository - make sure GITHUB_TOKEN or GH_TOKEN is set",
        );
      } else if (error.message.includes("401")) {
        console.error(
          `  ❌ Failed to fetch PR #${prNumber}: ${error.message}`,
        );
        console.error("      Your GitHub token is invalid or expired");
      } else {
        console.error(
          `  ❌ Failed to process PR #${prNumber}: ${error.message}`,
        );
      }
      console.error("      Skipping...");
    }
  }

  console.log(`\n✅ Successfully fetched ${prs.length} PRs\n`);

  const result = {
    packageName,
    baseRef,
    baseVersion: resolvedBaseVersion,
    version,
    prs,
  };

  // When called directly from CLI, generate basic changelog
  if (!dryRun && require.main === module) {
    if (prs.length > 0) {
      const repoRoot = getRepoRoot();
      const changelogDir = path.join(repoRoot, packagePath, "changelog", version);
      if (!fs.existsSync(changelogDir)) {
        fs.mkdirSync(changelogDir, { recursive: true });
      }

      const changelog = generateBasicChangelog(version, prs);
      fs.writeFileSync(path.join(changelogDir, "CHANGELOG.md"), changelog);
      console.log(`✅ Generated ${changelogDir}/CHANGELOG.md`);
    } else {
      console.log("No valid PRs to generate changelog");
    }
  }

  return result;
}

/**
 * CLI entry point
 */
async function main() {
  const params = parseArgs(process.argv.slice(2));

  if (!params.package) {
    console.error("Usage:");
    console.error(
      "  node scripts/generate-changelog-qvac.cjs --package=<name> [options]",
    );
    console.error("");
    console.error("Options:");
    console.error("  --package        Package name (e.g., sdk)");
    console.error(
      "  --base-commit    Initial commit SHA (overrides tag lookup)",
    );
    console.error("  --base-version   Version label for base commit");
    console.error("  --release-type   minor or patch (auto-detected from package.json version)");
    console.error("  --dry-run        Show output without writing files");
    process.exit(1);
  }

  console.log("🚀 Generating changelog...\n");

  try {
    const result = await generateChangelog({
      packageName: params.package,
      baseCommit: params["base-commit"] || undefined,
      baseVersion: params["base-version"] || undefined,
      releaseType: params["release-type"] || undefined,
      dryRun: params["dry-run"] !== undefined,
    });

    if (params["dry-run"]) {
      console.log("\n📋 Dry run result:");
      console.log(JSON.stringify(result, null, 2));
    } else {
      console.log("\n🎉 Changelog generation complete!");
    }
  } catch (error) {
    console.error(`\n❌ ${error.message}`);
    process.exit(1);
  }
}

if (require.main === module) {
  main().catch((error) => {
    console.error(`\n❌ ${error.message}`);
    process.exit(1);
  });
}

module.exports = {
  generateChangelog,
  getLatestTag,
  extractVersionFromTag,
  detectReleaseType,
  resolveBaseRef,
  getPRNumbers,
  extractPRNumberFromSubject,
  assertChangelogHistoryReady,
  fetchPRMetadata,
  getGitHubToken,
  getRepoRoot,
  getRepoFromRemote,
  getPackageVersion,
  generateBasicChangelog,
  parseArgs,
  git,
};
