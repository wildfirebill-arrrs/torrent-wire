import express, { type Express, type NextFunction, type Request, type Response } from 'express';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { z, ZodError, type ZodType } from 'zod';
import { MAX_RELEASE_GROUPS, MAX_REFRESH_INTERVAL_MINUTES, MIN_REFRESH_INTERVAL_MINUTES } from '../shared/settings';
import { AppError, asErrorMessage, badRequest, redactSecrets } from './errors';
import { DataStore } from './store';
import { SecretBox } from './secret-box';
import { TorznabClient } from './torznab';
import { ReleaseService } from './feed';
import { RefreshService } from './refresh';
import { FeedScheduler } from './scheduler';
import { ProwlarrCatalog, ProwlarrClient } from './prowlarr';
import { WireService } from './wire';
import { runToDto, type FetchLike } from './dto';

export interface CreateAppOptions {
  dataDir?: string;
  secretKey?: Buffer;
  fetchImpl?: FetchLike;
  intervalMs?: number;
  now?: () => number;
  /** Directory of the built web UI. Set to null to disable static file serving. */
  staticDir?: string | null;
}

export interface AppContext {
  app: Express;
  store: DataStore;
  service: WireService;
  releaseService: ReleaseService;
  refreshService: RefreshService;
  scheduler: FeedScheduler;
  catalog: ProwlarrCatalog;
  start: () => void;
  stop: () => Promise<void>;
}

const indexerInputSchema = z.object({
  name: z.string().trim().min(1, 'Indexer name is required.').max(80, 'Indexer name must be 80 characters or fewer.'),
  kind: z.enum(['torznab', 'jackett']),
  baseUrl: z.string().trim().min(1, 'Indexer URL is required.').max(500),
  apiPath: z.string().trim().max(100).optional(),
  apiKey: z.string().max(500).optional(),
  categories: z.array(z.number().int().min(1).max(9_999_999)).max(50).optional(),
  feedQuery: z.string().trim().max(200).optional(),
  enabled: z.boolean().optional(),
});

const categoryDefaultsSchema = z.object({
  byIndexer: z.record(z.string().max(64), z.string().max(80)).optional(),
  byMediaType: z.record(z.string().max(8), z.string().max(80)).optional(),
});

const downloaderInputSchema = z.object({
  name: z.string().trim().min(1, 'Download client name is required.').max(80, 'Download client name must be 80 characters or fewer.'),
  type: z.enum(['qbittorrent', 'transmission', 'qui']),
  url: z.string().trim().min(1, 'Download client URL is required.').max(500),
  username: z.string().max(200).optional(),
  password: z.string().max(500).optional(),
  quiInstanceId: z.number().int().positive().optional(),
  quiInstanceName: z.string().trim().max(100, 'Instance name must be 100 characters or fewer.').optional(),
  category: z.string().trim().max(80).optional(),
  categoryDefaults: categoryDefaultsSchema.optional(),
  enabled: z.boolean().optional(),
});

const quiInstancesSchema = z.object({
  url: z.string().trim().min(1, 'qui URL is required.').max(500),
  apiKey: z.string().max(500).optional(),
  id: z.string().trim().min(1).max(64).optional(),
});

const enabledSchema = z.object({ enabled: z.boolean() });
const prowlarrConnectSchema = z.object({
  url: z.string().trim().min(1, 'Prowlarr URL is required.').max(500),
  apiKey: z.string().max(500).optional(),
});
const prowlarrImportSchema = z.object({
  ids: z.array(z.number().int().positive()).min(1, 'Select at least one Prowlarr indexer.').max(100),
});
const prowlarrAddSchema = z.object({
  catalogId: z.string().regex(/^[a-f0-9]{12}$/, 'Invalid catalog entry. Reload the catalog.'),
  name: z.string().trim().min(1, 'Indexer name is required.').max(100, 'Indexer name must be 100 characters or fewer.'),
  fields: z.record(z.string(), z.unknown()).default({}),
  addToMyIndexers: z.boolean().default(true),
});
const searchSchema = z.object({
  query: z.string().trim().min(1, 'Enter a search term.').max(200, 'Search text must be 200 characters or fewer.'),
  category: z.number().int().min(1000).max(8999).optional(),
  indexerIds: z.array(z.string().min(1).max(64)).max(100).optional(),
  limit: z.number().int().min(1).max(100).optional(),
});
const sendSchema = z.object({
  ref: z.string().trim().min(1, 'A release reference is required.').max(200),
  downloaderId: z.string().trim().min(1, 'Choose a download client.').max(64),
  category: z.string().trim().max(80, 'Category must be 80 characters or fewer.').optional(),
  allowDuplicate: z.boolean().optional(),
});
const settingsUpdateSchema = z.object({
  autoRefresh: z.boolean().optional(),
  refreshIntervalMinutes: z
    .number()
    .min(MIN_REFRESH_INTERVAL_MINUTES, `Refresh interval must be at least ${MIN_REFRESH_INTERVAL_MINUTES} minute.`)
    .max(MAX_REFRESH_INTERVAL_MINUTES, `Refresh interval must be ${MAX_REFRESH_INTERVAL_MINUTES} minutes or fewer.`)
    .optional(),
  releaseGroupMode: z.enum(['all', 'hide', 'only']).optional(),
  releaseGroups: z.array(z.string().max(80, 'Release group names must be 80 characters or fewer.')).max(MAX_RELEASE_GROUPS * 4).optional(),
});

function parseBody<T>(schema: ZodType<T>, body: unknown): T {
  const result = schema.safeParse(body ?? {});
  if (result.success) return result.data;
  const details = result.error.issues.map((issue) => {
    const pathName = issue.path.join('.') || 'body';
    const input = (issue as { input?: unknown }).input;
    if (issue.code === 'invalid_type' && input === undefined) return `${pathName} is required.`;
    return `${pathName}: ${issue.message}`;
  });
  throw badRequest(details[0] ?? 'Invalid request.', details.length > 1 ? details : undefined);
}

function formatZodError(error: ZodError): string[] {
  return error.issues.map((issue) => `${issue.path.join('.') || 'body'}: ${issue.message}`);
}

function idParam(req: Request, name = 'id'): string {
  return String(req.params[name] ?? '').trim();
}

export function createApp(options: CreateAppOptions = {}): AppContext {
  const now = options.now ?? (() => Date.now());
  const fetchImpl: FetchLike = options.fetchImpl ?? fetch;
  const dataDir = options.dataDir ?? path.resolve(process.cwd(), 'data');
  const box = options.secretKey ? new SecretBox(options.secretKey) : undefined;
  const store = new DataStore(dataDir, box);
  const torznab = new TorznabClient(fetchImpl);
  const releaseService = new ReleaseService(store, torznab, fetchImpl, now);
  const refreshService = new RefreshService(store, torznab, now);
  const catalog = new ProwlarrCatalog(() => new ProwlarrClient(store.config.prowlarr, fetchImpl), now);
  const scheduler = new FeedScheduler(store, (trigger, startedAtMs) => refreshService.run(trigger, startedAtMs), options.intervalMs, now);
  const service = new WireService({ store, torznab, releaseService, catalog, fetchImpl, now });

  const app = express();
  app.disable('x-powered-by');
  app.use((req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('X-Frame-Options', 'DENY');
    if (!req.path.startsWith('/api')) {
      res.setHeader(
        'Content-Security-Policy',
        "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self' data:; connect-src 'self'; base-uri 'self'; form-action 'self'; frame-ancestors 'none'",
      );
    }
    next();
  });
  app.use(express.json({ limit: '1mb' }));

  app.get('/api/health', (_req, res) => {
    res.json({ ok: true });
  });

  app.get('/api/status', (_req, res) => {
    res.json(service.status());
  });

  app.get('/api/feed', (_req, res) => {
    res.json(releaseService.getFeed());
  });

  app.get('/api/settings', (_req, res) => {
    res.json(service.getSettings());
  });

  app.put('/api/settings', async (req, res) => {
    const input = parseBody(settingsUpdateSchema, req.body);
    const settings = await service.updateSettings(input);
    scheduler.applySettings();
    res.json({ settings, status: service.status() });
  });

  app.post('/api/refresh', async (_req, res) => {
    const run = await scheduler.trigger('manual');
    res.json({ run: runToDto(run), status: service.status() });
  });

  app.post('/api/search', async (req, res) => {
    const input = parseBody(searchSchema, req.body);
    res.json(await service.search(input));
  });

  app.post('/api/send', async (req, res) => {
    const input = parseBody(sendSchema, req.body);
    res.json(await service.send(input.ref, input.downloaderId, input.category, { allowDuplicate: input.allowDuplicate }));
  });

  app.get('/api/activity', (req, res) => {
    const parsed = Number.parseInt(String(req.query.limit ?? '50'), 10);
    const limit = Number.isFinite(parsed) ? Math.min(Math.max(parsed, 1), 200) : 50;
    res.json(service.activity(limit));
  });

  // Indexers
  app.get('/api/indexers', (_req, res) => {
    res.json(service.listIndexers());
  });

  app.post('/api/indexers/test', async (req, res) => {
    const body = (req.body ?? {}) as Record<string, unknown>;
    const id = typeof body.id === 'string' && body.id ? body.id : undefined;
    const input = parseBody(indexerInputSchema, body);
    res.json(await service.testIndexerInput(input, id));
  });

  app.post('/api/indexers', async (req, res) => {
    const input = parseBody(indexerInputSchema, req.body);
    res.status(201).json(service.createIndexer(input));
  });

  app.put('/api/indexers/:id', async (req, res) => {
    const input = parseBody(indexerInputSchema, req.body);
    res.json(await service.updateIndexer(idParam(req), input));
  });

  app.patch('/api/indexers/:id', async (req, res) => {
    const { enabled } = parseBody(enabledSchema, req.body);
    res.json(await service.setIndexerEnabled(idParam(req), enabled));
  });

  app.post('/api/indexers/:id/test', async (req, res) => {
    res.json(await service.testIndexerById(idParam(req)));
  });

  app.delete('/api/indexers/:id', async (req, res) => {
    res.json(await service.deleteIndexer(idParam(req)));
  });

  // Downloaders
  app.get('/api/downloaders', (_req, res) => {
    res.json(service.listDownloaders());
  });

  app.get('/api/downloaders/:id/categories', async (req, res) => {
    res.json(await service.getDownloaderCategories(idParam(req)));
  });

  app.post('/api/downloaders/qui/instances', async (req, res) => {
    const input = parseBody(quiInstancesSchema, req.body);
    res.json(await service.listQuiInstances(input, input.id));
  });

  app.post('/api/downloaders/test', async (req, res) => {
    const body = (req.body ?? {}) as Record<string, unknown>;
    const id = typeof body.id === 'string' && body.id ? body.id : undefined;
    const input = parseBody(downloaderInputSchema, body);
    res.json(await service.testDownloaderInput(input, id));
  });

  app.post('/api/downloaders', async (req, res) => {
    const input = parseBody(downloaderInputSchema, req.body);
    res.status(201).json(service.createDownloader(input));
  });

  app.put('/api/downloaders/:id', async (req, res) => {
    const input = parseBody(downloaderInputSchema, req.body);
    res.json(await service.updateDownloader(idParam(req), input));
  });

  app.patch('/api/downloaders/:id', async (req, res) => {
    const { enabled } = parseBody(enabledSchema, req.body);
    res.json(await service.setDownloaderEnabled(idParam(req), enabled));
  });

  app.post('/api/downloaders/:id/test', async (req, res) => {
    res.json(await service.testDownloaderById(idParam(req)));
  });

  app.delete('/api/downloaders/:id', async (req, res) => {
    res.json(await service.deleteDownloader(idParam(req)));
  });

  // Prowlarr
  app.get('/api/prowlarr', (_req, res) => {
    res.json(service.getProwlarrConfig());
  });

  app.put('/api/prowlarr', async (req, res) => {
    const input = parseBody(prowlarrConnectSchema, req.body);
    res.json(await service.connectProwlarr(input));
  });

  app.get('/api/prowlarr/indexers', async (_req, res) => {
    res.json(await service.listProwlarrIndexers());
  });

  app.post('/api/prowlarr/import', async (req, res) => {
    const input = parseBody(prowlarrImportSchema, req.body);
    res.json(await service.importProwlarrIndexers(input.ids));
  });

  app.get('/api/prowlarr/catalog', async (_req, res) => {
    res.json(await service.getProwlarrCatalog());
  });

  app.get('/api/prowlarr/catalog/:id', async (req, res) => {
    const id = idParam(req);
    if (!/^[a-f0-9]{12}$/.test(id)) throw badRequest('Invalid catalog entry. Reload the catalog.');
    res.json(await service.getProwlarrCatalogDetail(id));
  });

  app.post('/api/prowlarr/indexers', async (req, res) => {
    const input = parseBody(prowlarrAddSchema, req.body);
    res.status(201).json(await service.addProwlarrIndexer(input));
  });

  app.use('/api', (_req, res) => {
    res.status(404).json({ error: 'API endpoint not found.' });
  });

  // Built web UI (production) with a single-page-app fallback.
  const staticDir = options.staticDir === undefined ? path.resolve(process.cwd(), 'dist', 'web') : options.staticDir;
  const indexFile = staticDir ? path.join(staticDir, 'index.html') : null;
  if (staticDir && indexFile && existsSync(staticDir)) {
    app.use(express.static(staticDir, { index: false, maxAge: '1h' }));
    app.use((req, res, next) => {
      if (req.method === 'GET' && !req.path.startsWith('/api') && existsSync(indexFile)) {
        try {
          const html = readFileSync(indexFile, 'utf8');
          res.setHeader('Cache-Control', 'no-cache');
          res.type('html').send(html);
          return;
        } catch {
          next();
          return;
        }
      }
      next();
    });
  } else {
    app.use((req, res, next) => {
      if (req.method === 'GET' && !req.path.startsWith('/api')) {
        res.status(404).type('text/plain').send('The web UI is not built yet. Run "npm run build", or use "npm run dev" for development.');
        return;
      }
      next();
    });
  }

  app.use((_req, res) => {
    res.status(404).json({ error: 'Not found.' });
  });

  const errorHandler = (error: unknown, _req: Request, res: Response, _next: NextFunction): void => {
    if (res.headersSent) return;
    const secrets = store.allSecrets();
    if (error instanceof ZodError) {
      const details = formatZodError(error);
      res.status(400).json({ error: details[0] ?? 'Invalid request.', details });
      return;
    }
    if (error instanceof AppError) {
      res.status(error.status).json({
        error: redactSecrets(error.message, secrets),
        ...(error.details ? { details: error.details.map((detail) => redactSecrets(detail, secrets)) } : {}),
      });
      return;
    }
    const err = error as { type?: string; message?: string; status?: number };
    if (err?.type === 'entity.parse.failed') {
      res.status(400).json({ error: 'Request body must be valid JSON.' });
      return;
    }
    if (err?.type === 'entity.too.large') {
      res.status(413).json({ error: 'Request body is too large.' });
      return;
    }
    console.error(`[torrent-wire] Unexpected error: ${redactSecrets(asErrorMessage(error), secrets)}`);
    res.status(500).json({ error: 'Unexpected server error.' });
  };
  app.use(errorHandler);

  return {
    app,
    store,
    service,
    releaseService,
    refreshService,
    scheduler,
    catalog,
    start: () => scheduler.start(),
    stop: async () => {
      scheduler.stop();
      await store.saveState().catch(() => undefined);
    },
  };
}
