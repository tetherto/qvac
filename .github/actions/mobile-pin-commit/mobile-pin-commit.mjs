#!/usr/bin/env node
// Resolves a mobile run's ref to one commit, once, and refuses it unless it is this repository's code or a fork commit
// with fork-ci approval on that exact SHA. Every later job checks out the SHA this returns: a ref resolved again later
// could name a newer commit nobody approved. Load it from the dispatched branch, never the ref under test.

import { appendFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'

import { isApproved } from '../pr-check-trust/pr-check-trust.mjs'
import { BRANCH_EVENTS, PR_BUILD, builtSha } from '../../scripts/prebuild-reuse.mjs'

const SHA = /^[0-9a-f]{40}$/
const PULL = /^refs\/pull\/(\d+)\/head$/
const NAME = /^(refs\/(heads|tags)\/)?[A-Za-z0-9][A-Za-z0-9._/+-]*$/
const BUILD_STATUS = 'qvac/pr-build-test'
// GitHub keeps at most 1000 statuses per commit and context, newest first.
const STATUS_PAGES = 10

export class Refusal extends Error {}

// The candidate refs a ref names. A bare name is tried as a branch, then a tag, never as a commit: the commits API
// resolves any commit in the fork network, a fork's included, so resolving it proves nothing about whose code it is.
export function parseRef(ref) {
  const value = String(ref ?? '').trim()
  if (value === '') return { kind: 'default' }
  if (SHA.test(value)) return { kind: 'sha', sha: value }
  const pull = PULL.exec(value)
  if (pull) return { kind: 'pull', number: Number(pull[1]) }
  // Only branches and tags: refs/pull/<n>/merge and other refs hold code no one in this repository pushed.
  if (value.startsWith('refs/') && !/^refs\/(heads|tags)\//.test(value)) return { kind: 'invalid' }
  if (!NAME.test(value) || value.includes('..') || value.endsWith('/') || value.endsWith('.lock'))
    return { kind: 'invalid' }
  if (value.startsWith('refs/')) return { kind: 'name', candidates: [value] }
  return { kind: 'name', candidates: [`refs/heads/${value}`, `refs/tags/${value}`] }
}

// Whether any qvac/pr-build-test status on the commit links to the run. Only a PR build of that commit posts one, and
// a later build only adds to the history, so the newest status alone would wrongly disown an older run.
async function statusLinks(sha, runId, get) {
  const suffix = `/actions/runs/${runId}`
  for (let page = 1; page <= STATUS_PAGES; page++) {
    const statuses = (await get(`commits/${sha}/statuses?per_page=100&page=${page}`)) ?? []
    if (statuses.some((s) => s?.context === BUILD_STATUS && String(s.target_url ?? '').endsWith(suffix))) return true
    if (statuses.length < 100) return false
  }
  return false
}

// The commit a prebuild run built, or '' when the run does not prove it. A PR build is a workflow_run of the default
// branch, so its head_sha is the default branch's and the PR head it built is in its run name. A dispatch puts its sha
// input in that name too, but builds it only when it also names the PR, and then posts qvac/pr-build-test on that
// commit linking back to the run; without the PR it builds its own head_sha.
export async function builtCommit(run, get) {
  const named = run?.path === PR_BUILD ? builtSha(run) : ''
  if (named) {
    if (run.event === 'workflow_run' || named === run.head_sha) return named
    return (await statusLinks(named, run.id, get)) ? named : ''
  }
  // Any other run built its own head_sha, but only a branch event on this repository's own code counts, as in
  // prebuild-reuse.mjs's trusted(): a fork's pull_request run built whatever its own workflow files said.
  if (!BRANCH_EVENTS.includes(run?.event)) return ''
  if (!run?.repository?.id || run.head_repository?.id !== run.repository.id) return ''
  return SHA.test(run?.head_sha ?? '') ? run.head_sha : ''
}

const same = (a, b) => String(a ?? '').toLowerCase() === String(b ?? '').toLowerCase()

// Workflow command data: a refusal echoes the dispatch inputs, and a newline in one would start a new command.
export const commandData = (text) =>
  String(text).replace(/%/g, '%25').replace(/\r/g, '%0D').replace(/\n/g, '%0A')

// `get` takes a path under repos/<repo>/ and returns the parsed body, or null when the API reports no such object.
export async function pin({ ref, dispatchedSha, repo, prebuildRunId, get }) {
  if (!SHA.test(dispatchedSha ?? '')) throw new Refusal(`no dispatched commit to pin, got '${dispatchedSha}'`)
  const approved = async (sha) => isApproved((await get(`commits/${sha}/status`))?.statuses)
  const parsed = parseRef(ref)
  let sha
  let why

  if (parsed.kind === 'invalid') {
    throw new Refusal(`ref '${ref}' is not a branch, tag, refs/pull/<number>/head or full 40-character commit SHA`)
  } else if (parsed.kind === 'default') {
    sha = dispatchedSha
    why = 'the commit this run was dispatched on'
  } else if (parsed.kind === 'name') {
    for (const candidate of parsed.candidates) {
      const commit = await get(`commits/${candidate.split('/').map(encodeURIComponent).join('/')}`)
      if (commit?.sha) {
        sha = commit.sha
        why = `${candidate} in ${repo}`
        break
      }
    }
    if (!sha) throw new Refusal(`'${ref}' is not a branch or tag of ${repo}`)
  } else if (parsed.kind === 'pull') {
    const pr = await get(`pulls/${parsed.number}`)
    if (!pr?.head?.sha) throw new Refusal(`${repo} has no pull request #${parsed.number}`)
    sha = pr.head.sha
    if (same(pr.head.repo?.full_name, repo)) {
      why = `the head of same-repo PR #${parsed.number}`
    } else if (await approved(sha)) {
      why = `the head of fork PR #${parsed.number}, with fork-ci approval on this commit`
    } else {
      throw new Refusal(
        `PR #${parsed.number} is from a fork and its head ${sha} has no fork-ci approval. ` +
          'Approve fork-ci on its PR build and test run for this commit, then dispatch again.'
      )
    }
  } else {
    sha = parsed.sha
    if (sha === dispatchedSha) {
      why = 'the commit this run was dispatched on'
    } else if (['ahead', 'identical'].includes((await get(`compare/${sha}...${dispatchedSha}`))?.status)) {
      why = 'an ancestor of the commit this run was dispatched on'
    } else if (
      ((await get(`commits/${sha}/pulls`)) ?? []).some(
        (pr) => pr?.state === 'open' && pr.head?.sha === sha && same(pr.head?.repo?.full_name, repo)
      )
    ) {
      why = 'the head of an open same-repo PR'
    } else if (await approved(sha)) {
      why = 'a commit with fork-ci approval'
    } else {
      throw new Refusal(
        `${sha} is not on the dispatched branch, not the head of a same-repo PR, and has no fork-ci approval. ` +
          'For a fork PR, approve fork-ci on its PR build and test run for this commit, then dispatch again.'
      )
    }
  }

  if (prebuildRunId) {
    const run = await get(`actions/runs/${prebuildRunId}`)
    if (!run) throw new Refusal(`${repo} has no workflow run ${prebuildRunId}`)
    const built = await builtCommit(run, get)
    if (!built) {
      throw new Refusal(
        `cannot tell which commit run ${prebuildRunId} built. ` +
          'Use the run linked from the qvac/pr-build-test status on the commit under test.'
      )
    }
    if (built !== sha) {
      throw new Refusal(
        `run ${prebuildRunId} built ${built}, but ref '${ref || dispatchedSha}' is ${sha}. ` +
          'Dispatch with the PR build and test run for this commit, or with ref set to the commit that run built.'
      )
    }
  }

  return { sha, why }
}

export function github(env, request = fetch) {
  const base = env.GITHUB_API_URL || 'https://api.github.com'
  return async (path) => {
    const res = await request(`${base}/repos/${env.GITHUB_REPOSITORY}/${path}`, {
      headers: {
        authorization: `Bearer ${env.GH_TOKEN}`,
        accept: 'application/vnd.github+json',
        'x-github-api-version': '2022-11-28'
      }
    })
    // 404 and 422 are the API's "no such ref, commit or object"; anything else fails closed.
    if (res.status === 404 || res.status === 422) return null
    if (!res.ok) throw new Error(`GET repos/${env.GITHUB_REPOSITORY}/${path}: HTTP ${res.status}`)
    return res.json()
  }
}

export async function main(env = process.env, request = fetch) {
  try {
    if (!/^\d*$/.test(env.PREBUILD_RUN_ID ?? ''))
      throw new Refusal(`prebuild run id must be a number, got '${env.PREBUILD_RUN_ID}'`)
    const { sha, why } = await pin({
      ref: env.REF,
      dispatchedSha: env.GITHUB_SHA,
      repo: env.GITHUB_REPOSITORY,
      prebuildRunId: env.PREBUILD_RUN_ID,
      get: github(env, request)
    })
    console.log(`::notice title=Mobile tests pinned::${commandData(`${sha}, ${why}`)}`)
    if (env.GITHUB_STEP_SUMMARY)
      appendFileSync(env.GITHUB_STEP_SUMMARY, `### Mobile tests pinned to \`${sha}\`\n\n${why}\n`)
    if (env.GITHUB_OUTPUT) appendFileSync(env.GITHUB_OUTPUT, `sha=${sha}\n`)
    return 0
  } catch (error) {
    console.log(`::error title=Mobile tests refused::${commandData(error.message)}`)
    return 1
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) process.exitCode = await main()
