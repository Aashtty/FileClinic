# Deploy FileClinic on Vercel

## First deployment

1. Push this repository to GitHub and import it into Vercel. Select the Next.js preset and Node.js 24.x. Use `main` as the production branch. Keep project OIDC enabled.
2. In Vercel, open **Storage**, create a **private** Blob store, and connect it to this project for Development, Preview, and Production. Keep OIDC enabled and check that Vercel added `BLOB_STORE_ID` for each environment. Existing connections with `BLOB_READ_WRITE_TOKEN` also work. The preview and production environments can use separate private stores.
3. From a checkout of the repository, run these commands. The script builds the worker images, tests the restored snapshot with a sample JPG and PDF, and returns a snapshot ID. This step needs Node.js and Vercel access.

   ```sh
   npm ci
   npx vercel link
   npx vercel env pull .env.local
   node --env-file=.env.local scripts/provision-vercel-worker.mjs
   ```

4. In **Settings → Environment Variables**, add `CLINIC_SANDBOX_SNAPSHOT_ID` for Preview and Production. Paste the `snap_…` value from step 3. Leave `CLINIC_API_URL` unset so the app uses its built-in Vercel routes.
5. Redeploy. Check `/api/health` for `"ready": true` and `"runtime": "vercel"`. Run **Sample files → Application scan**, make it searchable, and download the PDF and verification report. Try uploading a JPG, resizing it, and running a two-file batch to check browser-to-Blob uploads and ZIP downloads.

The repository declares the Vercel Queue consumer in `vercel.json`. If Vercel reports a missing trigger, check that Queues is available on your project before redeploying. [Vercel Queues quickstart](https://vercel.com/docs/queues/quickstart)

## Updates and CI

GitHub Actions builds the Vercel app and runs the Docker integration suite. Vercel's Git integration makes preview deployments for branches and production deployments from `main`. Require the **verify** check before merging if you want merges to wait for CI. [Vercel GitHub integration](https://vercel.com/docs/git/vercel-for-github)

When `workers/` changes, rerun the snapshot script, set the new ID for Preview, and check a sample workflow in a fresh preview deployment. Then update Production and redeploy. Keep the previous snapshot ID handy for rollback.

To test an existing snapshot, pull the environment you want to check and run the worker check. It uses the repository's fictional samples.

```sh
npx vercel env pull .env.local --environment=production
node --env-file=.env.local scripts/check-vercel-worker.mjs
```

## Limits

Browsers send files directly to private Blob storage. FileClinic accepts up to 30 MB per file and 10 files per workspace or batch. File inspection and processing use the same Dockerfiles, libraries, and verification logic as the local app. Each cloud task has roughly four minutes of processing time, so long scans or multi-step jobs may time out on Vercel. Private files and records expire automatically. Temporary download links expire after one minute. Hobby usage limits still apply. [Vercel Functions limits](https://vercel.com/docs/functions/limitations), [Vercel Sandbox pricing and limits](https://vercel.com/docs/sandbox/pricing)
