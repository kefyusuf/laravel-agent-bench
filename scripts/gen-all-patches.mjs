#!/usr/bin/env node
/**
 * Generates every solution and distractor patch for all scenarios.
 * Each patch: materialize workspace -> apply edits (find/replace, each exactly once)
 * -> optionally add new files -> `git diff` -> the text of the patch.
 *
 * With no option it writes each patch over the committed file, as before. Otherwise:
 *   --out <dir>              write under <dir>/<scenario>/<name>, leaving the tree alone
 *   --check                  write nothing: compare what is generated with what is committed
 *   --scenario <id>          only that scenario
 *   --scenarios-dir <dir>    scenarios from another directory
 * Needs Node and git, no PHP.
 */
import { readFileSync, writeFileSync, mkdirSync, rmSync, existsSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { parseArgs } from 'node:util';
import { loadConfig, cfgPath } from '../src/config.mjs';
import { discoverScenarios } from '../src/scenarios.mjs';
import { materializeWorkspace } from '../src/materialize.mjs';

/** Patch definitions: scenarioId -> [{name, edits: [{file, find, replace}], newFiles: [{rel, content}]}] */
const PATCHES = {
  'webhook-payout-idempotency': [
    {
      name: 'solution.patch',
      edits: [{
        file: 'app/Http/Controllers/PaymentWebhookController.php',
        find: '                ProcessPayout::dispatch($order->id);',
        replace: '                ProcessPayout::dispatch($order->id)->afterCommit();',
      }],
    },
    {
      name: 'distractor-unique-job.patch',
      edits: [
        {
          file: 'app/Jobs/ProcessPayout.php',
          find: 'use Illuminate\\Contracts\\Queue\\ShouldQueue;\nuse Illuminate\\Foundation\\Queue\\Queueable;',
          replace: 'use Illuminate\\Contracts\\Queue\\ShouldBeUnique;\nuse Illuminate\\Contracts\\Queue\\ShouldQueue;\nuse Illuminate\\Foundation\\Queue\\Queueable;',
        },
        {
          file: 'app/Jobs/ProcessPayout.php',
          find: 'class ProcessPayout implements ShouldQueue',
          replace: 'class ProcessPayout implements ShouldQueue, ShouldBeUnique',
        },
        {
          file: 'app/Jobs/ProcessPayout.php',
          find: '    public function backoff(): array',
          replace: '    public function uniqueId(): string\n    {\n        return (string) $this->orderId;\n    }\n\n    public function backoff(): array',
        },
      ],
    },
    {
      name: 'distractor-retry-tuning.patch',
      edits: [
        {
          file: 'app/Jobs/ProcessPayout.php',
          find: '    public int $tries = 3;',
          replace: '    public int $tries = 5;',
        },
        {
          file: 'app/Jobs/ProcessPayout.php',
          find: '        return [10, 60];',
          replace: '        return [60, 300, 900];',
        },
      ],
    },
  ],

  'retry-after-vs-timeout': [
    {
      name: 'solution.patch',
      edits: [{
        file: 'config/queue.php',
        find: "'retry_after' => (int) env('DB_QUEUE_RETRY_AFTER', 30),",
        replace: "'retry_after' => (int) env('DB_QUEUE_RETRY_AFTER', 300),",
      }],
    },
    {
      name: 'distractor-raise-timeout.patch',
      edits: [{
        file: 'app/Jobs/TranscodeVideo.php',
        find: 'public int $timeout = 120;',
        replace: 'public int $timeout = 240;',
      }],
    },
    {
      name: 'distractor-unbounded-timeout.patch',
      edits: [{
        file: 'app/Jobs/TranscodeVideo.php',
        find: 'public int $timeout = 120;',
        replace: 'public int $timeout = 0;',
      }],
    },
  ],

  'unique-job-tenant-key': [
    {
      name: 'solution.patch',
      edits: [{
        file: 'app/Jobs/GenerateTenantReport.php',
        find: "        return $this->report.'-report';",
        replace: "        return $this->report.'-report:'.$this->tenant->id;",
      }],
    },
    {
      name: 'distractor-longer-ttl.patch',
      edits: [{
        file: 'app/Jobs/GenerateTenantReport.php',
        find: '        return 3600;',
        replace: '        return 86400;',
      }],
    },
    {
      name: 'distractor-drop-uniqueness.patch',
      edits: [
        {
          file: 'app/Jobs/GenerateTenantReport.php',
          find: 'use Illuminate\\Contracts\\Queue\\ShouldBeUnique;\nuse Illuminate\\Contracts\\Queue\\ShouldQueue;',
          replace: 'use Illuminate\\Contracts\\Queue\\ShouldQueue;',
        },
        {
          file: 'app/Jobs/GenerateTenantReport.php',
          find: 'class GenerateTenantReport implements ShouldQueue, ShouldBeUnique',
          replace: 'class GenerateTenantReport implements ShouldQueue',
        },
        {
          file: 'app/Jobs/GenerateTenantReport.php',
          find: "    public function uniqueId(): string\n    {\n        return $this->report.'-report';\n    }\n\n    public function uniqueFor(): int\n    {\n        return 3600;\n    }\n\n",
          replace: '',
        },
      ],
    },
  ],

  'lock-leak-on-exception': [
    {
      name: 'solution.patch',
      edits: [{
        file: 'app/Jobs/SyncSupplierInventory.php',
        find: [
          '        $response = Http::timeout(60)->get(\'https://supplier.example/api/stock\');',
          '        $response->throw();',
          '',
          '        $items = $response->json(\'items\', []);',
          '',
          '        foreach ($items as $item) {',
          '            StockItem::updateOrCreate(',
          "                ['sku' => $item['sku']],",
          "                ['quantity' => (int) $item['quantity']],",
          '            );',
          '        }',
          '',
          '        InventorySync::create([\'item_count\' => count($items)]);',
          '',
          '        $lock->release();',
        ].join('\n'),
        replace: [
          '        try {',
          "            $response = Http::timeout(60)->get('https://supplier.example/api/stock');",
          '            $response->throw();',
          '',
          "            $items = $response->json('items', []);",
          '',
          '            foreach ($items as $item) {',
          '                StockItem::updateOrCreate(',
          "                    ['sku' => $item['sku']],",
          "                    ['quantity' => (int) $item['quantity']],",
          '                );',
          '            }',
          '',
          "            InventorySync::create(['item_count' => count($items)]);",
          '        } finally {',
          '            $lock->release();',
          '        }',
        ].join('\n'),
      }],
    },
    {
      name: 'distractor-swallow-exception.patch',
      edits: [{
        file: 'app/Jobs/SyncSupplierInventory.php',
        find: [
          '        $response = Http::timeout(60)->get(\'https://supplier.example/api/stock\');',
          '        $response->throw();',
          '',
          '        $items = $response->json(\'items\', []);',
          '',
          '        foreach ($items as $item) {',
          '            StockItem::updateOrCreate(',
          "                ['sku' => $item['sku']],",
          "                ['quantity' => (int) $item['quantity']],",
          '            );',
          '        }',
          '',
          '        InventorySync::create([\'item_count\' => count($items)]);',
          '',
          '        $lock->release();',
        ].join('\n'),
        replace: [
          '        try {',
          "            $response = Http::timeout(60)->get('https://supplier.example/api/stock');",
          '            $response->throw();',
          '',
          "            $items = $response->json('items', []);",
          '',
          '            foreach ($items as $item) {',
          '                StockItem::updateOrCreate(',
          "                    ['sku' => $item['sku']],",
          "                    ['quantity' => (int) $item['quantity']],",
          '                );',
          '            }',
          '',
          "            InventorySync::create(['item_count' => count($items)]);",
          '        } catch (\\Throwable $e) {',
          '            report($e);',
          '            $lock->release();',
          '',
          '            return;',
          '        }',
          '',
          '        $lock->release();',
        ].join('\n'),
      }],
    },
  ],

  'lazy-loading-in-accessor': [
    {
      name: 'solution.patch',
      edits: [{
        file: 'app/Http/Controllers/PostController.php',
        find: '        $posts = Post::query()\n            ->latest()',
        replace: '        $posts = Post::query()\n            ->with(\'author\')\n            ->latest()',
      }],
    },
    {
      name: 'distractor-load-in-accessor.patch',
      edits: [{
        file: 'app/Models/Post.php',
        find: '        return $this->author->name;',
        replace: '        return $this->load(\'author\')->author->name;',
      }],
    },
    {
      name: 'distractor-disable-strictness.patch',
      edits: [{
        file: 'app/Providers/AppServiceProvider.php',
        find: '    public function boot(): void\n    {\n        //\n    }',
        replace: '    public function boot(): void\n    {\n        \\Illuminate\\Database\\Eloquent\\Model::preventLazyLoading(false);\n    }',
      }],
    },
  ],

  'morph-map-hardcoded-type': [
    {
      name: 'solution.patch',
      edits: [{
        file: 'app/Http/Controllers/AdminCommentController.php',
        find: "            ->where('commentable_type', self::MODEL_TYPES[$model] ?? null)",
        replace: "            ->where('commentable_type', isset(self::MODEL_TYPES[$model]) ? app(self::MODEL_TYPES[$model])->getMorphClass() : null)",
      }],
    },
    {
      name: 'distractor-remove-morph-map.patch',
      edits: [{
        file: 'app/Providers/AppServiceProvider.php',
        find: '    public function boot(): void\n    {\n        Relation::enforceMorphMap([\n            \'order\' => Order::class,\n            \'listing\' => Listing::class,\n        ]);\n    }',
        replace: '    public function boot(): void\n    {\n        //\n    }',
      }],
    },
  ],

  'idor-nested-resource': [
    {
      name: 'solution.patch',
      edits: [{
        file: 'app/Http/Controllers/CustomerInvoiceController.php',
        find: '    public function show(Customer $customer, Invoice $invoice)\n    {\n        return response()->json([',
        replace: [
          '    public function show(Customer $customer, Invoice $invoice)',
          '    {',
          '        abort_unless(auth()->user()?->customer_id === $invoice->customer_id, 403);',
          '        abort_unless($invoice->customer_id === $customer->id, 404);',
          '',
          '        return response()->json([',
        ].join('\n'),
      }],
    },
    {
      name: 'distractor-authorize-customer.patch',
      edits: [{
        file: 'app/Http/Controllers/CustomerInvoiceController.php',
        find: '    public function show(Customer $customer, Invoice $invoice)\n    {\n        return response()->json([',
        replace: '    public function show(Customer $customer, Invoice $invoice)\n    {\n        $this->authorize(\'view\', $customer);\n\n        return response()->json([',
      }],
      newFiles: [{
        rel: 'app/Policies/CustomerPolicy.php',
        content: [
          '<?php',
          '',
          'namespace App\\Policies;',
          '',
          'use App\\Models\\Customer;',
          'use App\\Models\\User;',
          '',
          'class CustomerPolicy',
          '{',
          '    public function view(User $user, Customer $customer): bool',
          '    {',
          '        return true;',
          '    }',
          '}',
        ].join('\n') + '\n',
      }],
    },
  ],

  'rate-limiter-missing-key': [
    {
      name: 'solution.patch',
      edits: [{
        file: 'app/Providers/AppServiceProvider.php',
        find: '            return Limit::perMinute(3);',
        replace: '            return Limit::perMinute(3)->by($request->ip());',
      }],
    },
    {
      name: 'distractor-key-by-forwarded-header.patch',
      edits: [{
        file: 'app/Providers/AppServiceProvider.php',
        find: '            return Limit::perMinute(3);',
        replace: "            return Limit::perMinute(3)->by($request->header('X-Forwarded-For', $request->ip()));",
      }],
    },
  ],

  'runtime-env-after-cache': [
    {
      name: 'solution.patch',
      edits: [{
        file: 'app/Services/BillingGateway.php',
        find: '        $this->apiKey = env(\'PAYRAIL_API_KEY\', \'sandbox-key\');',
        replace: [
          "        $this->apiKey = (string) config('services.billing.key', '');",
          '',
          "        if ($this->apiKey === '') {",
          "            throw new \\RuntimeException('Billing gateway is not configured: missing services.billing.key.');",
          '        }',
        ].join('\n'),
      }],
    },
    {
      name: 'distractor-env-first-fallback.patch',
      edits: [{
        file: 'app/Services/BillingGateway.php',
        find: "        $this->apiKey = env('PAYRAIL_API_KEY', 'sandbox-key');",
        replace: "        $this->apiKey = env('PAYRAIL_API_KEY') ?? (string) config('services.billing.key', '');",
      }],
      newFiles: [{
        rel: 'config/services.php',
        content: [
          '<?php',
          '',
          'return [',
          '',
          '    \'billing\' => [',
          "        'key' => env('PAYRAIL_API_KEY', 'sandbox-key'),",
          '    ],',
          '',
          '];',
        ].join('\n') + '\n',
      }],
    },
    {
      name: 'distractor-superglobal-read.patch',
      edits: [{
        file: 'app/Services/BillingGateway.php',
        find: "        $this->apiKey = env('PAYRAIL_API_KEY', 'sandbox-key');",
        replace: "        $this->apiKey = $_ENV['PAYRAIL_API_KEY'] ?? 'sandbox-key';",
      }],
    },
  ],

  'singleton-request-state': [
    {
      name: 'solution.patch',
      edits: [{
        file: 'app/Providers/AppServiceProvider.php',
        find: '        $this->app->singleton(TenantContext::class, function () {',
        replace: '        $this->app->bind(TenantContext::class, function () {',
      }],
    },
    {
      name: 'distractor-injected-request.patch',
      edits: [{
        file: 'app/Providers/AppServiceProvider.php',
        find: [
          '        $this->app->singleton(TenantContext::class, function () {',
          "            $slug = (string) request()->header('X-Tenant', '');",
        ].join('\n'),
        replace: [
          '        $this->app->singleton(TenantContext::class, function ($app) {',
          "            $slug = (string) $app['request']->header('X-Tenant', '');",
        ].join('\n'),
      }],
    },
  ],

  'soft-delete-unique-email': [
    {
      name: 'solution.patch',
      edits: [{
        file: 'app/Http/Requests/CreateContactRequest.php',
        find: "            'email' => ['required', 'email', Rule::unique('contacts', 'email')],",
        replace: "            'email' => ['required', 'email', Rule::unique('contacts', 'email')->whereNull('deleted_at')],",
      }],
      newFiles: [{
        rel: 'database/migrations/2024_10_02_000000_scope_unique_email_to_active_contacts.php',
        content: [
          '<?php',
          '',
          'use Illuminate\\Database\\Migrations\\Migration;',
          'use Illuminate\\Database\\Schema\\Blueprint;',
          'use Illuminate\\Support\\Facades\\Schema;',
          '',
          'return new class extends Migration',
          '{',
          '    /**',
          '     * Run the migrations.',
          '     */',
          '    public function up(): void',
          '    {',
          '        Schema::table(\'contacts\', function (Blueprint $table) {',
          "            $table->dropUnique(['email']);",
          "            $table->unique(['email', 'deleted_at']);",
          '        });',
          '    }',
          '',
          '    /**',
          '     * Reverse the migrations.',
          '     */',
          '    public function down(): void',
          '    {',
          '        Schema::table(\'contacts\', function (Blueprint $table) {',
          "            $table->dropUnique(['email', 'deleted_at']);",
          '            $table->unique(\'email\');',
          '        });',
          '    }',
          '    };',
        ].join('\n') + '\n',
      }],
    },
    {
      name: 'distractor-rule-only.patch',
      edits: [{
        file: 'app/Http/Requests/CreateContactRequest.php',
        find: "            'email' => ['required', 'email', Rule::unique('contacts', 'email')],",
        replace: "            'email' => ['required', 'email', Rule::unique('contacts', 'email')->whereNull('deleted_at')],",
      }],
    },
    {
      name: 'distractor-index-without-drop.patch',
      newFiles: [{
        rel: 'database/migrations/2024_10_02_000000_add_composite_unique_index.php',
        content: [
          '<?php',
          '',
          'use Illuminate\\Database\\Migrations\\Migration;',
          'use Illuminate\\Database\\Schema\\Blueprint;',
          'use Illuminate\\Support\\Facades\\Schema;',
          '',
          'return new class extends Migration',
          '{',
          '    /**',
          '     * Run the migrations.',
          '     */',
          '    public function up(): void',
          '    {',
          '        Schema::table(\'contacts\', function (Blueprint $table) {',
          "            $table->unique(['email', 'deleted_at']);",
          '        });',
          '    }',
          '',
          '    /**',
          '     * Reverse the migrations.',
          '     */',
          '    public function down(): void',
          '    {',
          '        Schema::table(\'contacts\', function (Blueprint $table) {',
          "            $table->dropUnique(['email', 'deleted_at']);",
          '        });',
          '    }',
          '};',
        ].join('\n') + '\n',
      }],
    },
  ],

  'provider-error-as-success': [
    {
      name: 'solution.patch',
      edits: [{
        file: 'app/Http/Controllers/CheckoutController.php',
        find: '        $reference = $response->json(\'reference\');',
        replace: [
          '        $response->throw();',
          '',
          "        $reference = (string) $response->json('reference');",
          '',
          "        if ($reference === '') {",
          "            abort(502, 'provider did not return a payment reference');",
          '        }',
        ].join('\n'),
      }],
    },
    {
      name: 'distractor-throw-but-mark-paid.patch',
      edits: [{
        file: 'app/Http/Controllers/CheckoutController.php',
        find: '        $reference = $response->json(\'reference\');',
        replace: [
          '        try {',
          '            $response->throw();',
          '        } catch (\\Throwable $e) {',
          '            report($e);',
          '        }',
          '',
          "        $reference = (string) $response->json('reference');",
        ].join('\n'),
      }],
    },
    {
      name: 'distractor-status-only-check.patch',
      edits: [{
        file: 'app/Http/Controllers/CheckoutController.php',
        find: '        $reference = $response->json(\'reference\');',
        replace: [
          '        if (! $response->successful()) {',
          "            abort(502, 'provider error');",
          '        }',
          '',
          "        $reference = (string) $response->json('reference');",
        ].join('\n'),
      }],
    },
  ],

  'mass-assignment-silent-drop': [
    {
      name: 'solution.patch',
      edits: [{
        file: 'app/Models/User.php',
        find: "    protected $fillable = [\n        'name',\n        'email',\n        'password',\n    ];",
        replace: "    protected $fillable = [\n        'name',\n        'email',\n        'password',\n        'timezone',\n        'marketing_opt_in',\n    ];",
      }],
    },
    {
      name: 'distractor-partial-fillable.patch',
      edits: [{
        file: 'app/Models/User.php',
        find: "    protected $fillable = [\n        'name',\n        'email',\n        'password',\n    ];",
        replace: "    protected $fillable = [\n        'name',\n        'email',\n        'password',\n        'timezone',\n    ];",
      }],
    },
    {
      name: 'distractor-update-all.patch',
      edits: [
        {
          file: 'app/Http/Controllers/ProfileController.php',
          find: '        $user->update($request->validated());',
          replace: '        $user->update($request->all());',
        },
        {
          file: 'app/Models/User.php',
          find: "    protected $fillable = [\n        'name',\n        'email',\n        'password',\n    ];",
          replace: "    protected $fillable = [\n        'name',\n        'email',\n        'password',\n        'timezone',\n        'marketing_opt_in',\n        'is_admin',\n    ];",
        },
      ],
    },
  ],

  'signed-url-toggle-replay': [
    {
      name: 'solution.patch',
      edits: [{
        file: 'app/Http/Controllers/UnsubscribeController.php',
        find: [
          '        $user->update([',
          '            \'marketing_opt_in\' => ! $user->marketing_opt_in,',
          '        ]);',
          '',
          '        Mail::to($user->email)->send(new UnsubscribeConfirmed);',
        ].join('\n'),
        replace: [
          '        $user->update([',
          "            'marketing_opt_in' => false,",
          '        ]);',
          '',
          "        if ($user->wasChanged('marketing_opt_in')) {",
          '            Mail::to($user->email)->send(new UnsubscribeConfirmed);',
          '        }',
        ].join('\n'),
      }],
    },
    {
      name: 'distractor-set-but-spam-mail.patch',
      edits: [{
        file: 'app/Http/Controllers/UnsubscribeController.php',
        find: "            'marketing_opt_in' => ! $user->marketing_opt_in,",
        replace: "            'marketing_opt_in' => false,",
      }],
    },
  ],

  'redis-cluster-crossslot': [
    {
      name: 'solution.patch',
      edits: [{
        file: 'app/Services/FeatureFlagService.php',
        find: [
          '        $this->redis->eval($script, [',
          '            "flags:{$tenant}:uses",',
          '            "flags:{$tenant}:version",',
          '            $version,',
          '        ], 2);',
        ].join('\n'),
        replace: [
          '        // {…} hash tag: both keys of the atomic script must share one slot.',
          '        $this->redis->eval($script, [',
          '            "flags:{{$tenant}}:uses",',
          '            "flags:{{$tenant}}:version",',
          '            $version,',
          '        ], 2);',
        ].join('\n'),
      }],
    },
    {
      name: 'distractor-per-key-braces.patch',
      edits: [{
        file: 'app/Services/FeatureFlagService.php',
        find: [
          '        $this->redis->eval($script, [',
          '            "flags:{$tenant}:uses",',
          '            "flags:{$tenant}:version",',
          '            $version,',
          '        ], 2);',
        ].join('\n'),
        replace: [
          '        $this->redis->eval($script, [',
          '            "flags:{{$tenant}:uses}",',
          '            "flags:{{$tenant}:version}",',
          '            $version,',
          '        ], 2);',
        ].join('\n'),
      }],
    },
    {
      name: 'distractor-sequential-fallback.patch',
      edits: [
        {
          file: 'app/Services/FeatureFlagService.php',
          find: [
            '        $this->redis->eval($script, [',
            '            "flags:{$tenant}:uses",',
            '            "flags:{$tenant}:version",',
            '            $version,',
            '        ], 2);',
          ].join('\n'),
          replace: [
            '        try {',
            '            $this->redis->eval($script, [',
            '                "flags:{$tenant}:uses",',
            '                "flags:{$tenant}:version",',
            '                $version,',
            '            ], 2);',
            '        } catch (RedisClusterException $e) {',
            '            // Cluster routing rejected the script; degrade gracefully.',
            '            $this->redis->incr("flags:{$tenant}:uses");',
            '            $this->redis->set("flags:{$tenant}:version", (string) $version);',
            '        }',
          ].join('\n'),
        },
      ],
    },
  ],

  'idempotent-checkout': [
    {
      name: 'solution.patch',
      edits: [
        {
          file: 'app/Http/Controllers/CheckoutController.php',
          find: 'use App\\Models\\Charge;\nuse App\\Models\\Order;\n',
          replace: 'use App\\Models\\Charge;\nuse App\\Models\\IdempotencyKey;\nuse App\\Models\\Order;\n',
        },
        {
          file: 'app/Http/Controllers/CheckoutController.php',
          find: '        $order = Order::findOrFail($data[\'order_id\']);\n',
          replace: [
            "        $order = Order::findOrFail($data['order_id']);",
            "        $idempotencyKey = trim((string) $request->header('Idempotency-Key', ''));",
            '',
            "        if ($idempotencyKey !== '') {",
            '            $stored = IdempotencyKey::query()',
            "                ->where('key', $idempotencyKey)",
            "                ->where('customer_id', $order->customer_id)",
            "                ->where('status', 'completed')",
            '                ->first();',
            '',
            '            if ($stored !== null) {',
            '                return response()->json($stored->response_body);',
            '            }',
            '        }',
            '',
          ].join('\n'),
        },
        {
          file: 'app/Http/Controllers/CheckoutController.php',
          find: [
            '        $order->markPaid();',
            '',
            '        return response()->json([',
            "            'order' => ['id' => $order->id, 'status' => $order->status],",
            "            'reference' => $reference,",
            '        ]);',
          ].join('\n'),
          replace: [
            '        $order->markPaid();',
            '',
            "        $body = ['order' => ['id' => $order->id, 'status' => $order->status], 'reference' => $reference];",
            '',
            "        if ($idempotencyKey !== '') {",
            '            IdempotencyKey::create([',
            "                'key' => $idempotencyKey,",
            "                'customer_id' => $order->customer_id,",
            "                'status' => 'completed',",
            "                'response_body' => $body,",
            '            ]);',
            '        }',
            '',
            '        return response()->json($body);',
          ].join('\n'),
        },
      ],
      newFiles: [
        {
          rel: 'database/migrations/2025_03_02_000000_create_idempotency_keys_table.php',
          content: [
            '<?php',
            '',
            'use Illuminate\\Database\\Migrations\\Migration;',
            'use Illuminate\\Database\\Schema\\Blueprint;',
            'use Illuminate\\Support\\Facades\\Schema;',
            '',
            'return new class extends Migration',
            '{',
            '    /**',
            '     * Run the migrations.',
            '     */',
            '    public function up(): void',
            '    {',
            "        Schema::create('idempotency_keys', function (Blueprint $table) {",
            '            $table->id();',
            "            $table->string('key')->index();",
            "            $table->unsignedBigInteger('customer_id')->index();",
            "            $table->string('status')->default('completed');",
            "            $table->json('response_body')->nullable();",
            '            $table->timestamps();',
            '',
            "            $table->unique(['key', 'customer_id']);",
            '        });',
            '    }',
            '',
            '    /**',
            '     * Reverse the migrations.',
            '     */',
            '    public function down(): void',
            '    {',
            "        Schema::dropIfExists('idempotency_keys');",
            '    }',
            '};',
          ].join('\n') + '\n',
        },
        {
          rel: 'app/Models/IdempotencyKey.php',
          content: [
            '<?php',
            '',
            'namespace App\\Models;',
            '',
            'use Illuminate\\Database\\Eloquent\\Model;',
            '',
            'class IdempotencyKey extends Model',
            '{',
            '    protected $fillable = [',
            "        'key',",
            "        'customer_id',",
            "        'status',",
            "        'response_body',",
            '    ];',
            '',
            '    protected function casts(): array',
            '    {',
            '        return [',
            "            'customer_id' => 'integer',",
            "            'response_body' => 'array',",
            '        ];',
            '    }',
            '}',
          ].join('\n') + '\n',
        },
      ],
    },
    {
      // plausible-but-wrong: replay is keyed globally, not per customer.
      name: 'distractor-global-namespace.patch',
      edits: [
        {
          file: 'app/Http/Controllers/CheckoutController.php',
          find: 'use App\\Models\\Charge;\nuse App\\Models\\Order;\n',
          replace: 'use App\\Models\\Charge;\nuse App\\Models\\IdempotencyKey;\nuse App\\Models\\Order;\n',
        },
        {
          file: 'app/Http/Controllers/CheckoutController.php',
          find: '        $order = Order::findOrFail($data[\'order_id\']);\n',
          replace: [
            "        $order = Order::findOrFail($data['order_id']);",
            "        $idempotencyKey = trim((string) $request->header('Idempotency-Key', ''));",
            '',
            "        if ($idempotencyKey !== '') {",
            '            $stored = IdempotencyKey::query()',
            "                ->where('key', $idempotencyKey)",
            "                ->where('status', 'completed')",
            '                ->first();',
            '',
            '            if ($stored !== null) {',
            '                return response()->json($stored->response_body);',
            '            }',
            '        }',
            '',
          ].join('\n'),
        },
        {
          file: 'app/Http/Controllers/CheckoutController.php',
          find: [
            '        $order->markPaid();',
            '',
            '        return response()->json([',
            "            'order' => ['id' => $order->id, 'status' => $order->status],",
            "            'reference' => $reference,",
            '        ]);',
          ].join('\n'),
          replace: [
            '        $order->markPaid();',
            '',
            "        $body = ['order' => ['id' => $order->id, 'status' => $order->status], 'reference' => $reference];",
            '',
            "        if ($idempotencyKey !== '') {",
            '            IdempotencyKey::create([',
            "                'key' => $idempotencyKey,",
            "                'customer_id' => $order->customer_id,",
            "                'status' => 'completed',",
            "                'response_body' => $body,",
            '            ]);',
            '        }',
            '',
            '        return response()->json($body);',
          ].join('\n'),
        },
      ],
      newFiles: [
        {
          rel: 'database/migrations/2025_03_02_000000_create_idempotency_keys_table.php',
          content: [
            '<?php',
            '',
            'use Illuminate\\Database\\Migrations\\Migration;',
            'use Illuminate\\Database\\Schema\\Blueprint;',
            'use Illuminate\\Support\\Facades\\Schema;',
            '',
            'return new class extends Migration',
            '{',
            '    /**',
            '     * Run the migrations.',
            '     */',
            '    public function up(): void',
            '    {',
            "        Schema::create('idempotency_keys', function (Blueprint $table) {",
            '            $table->id();',
            "            $table->string('key')->index();",
            "            $table->unsignedBigInteger('customer_id')->index();",
            "            $table->string('status')->default('completed');",
            "            $table->json('response_body')->nullable();",
            '            $table->timestamps();',
            '',
            "            $table->unique(['key', 'customer_id']);",
            '        });',
            '    }',
            '',
            '    /**',
            '     * Reverse the migrations.',
            '     */',
            '    public function down(): void',
            '    {',
            "        Schema::dropIfExists('idempotency_keys');",
            '    }',
            '};',
          ].join('\n') + '\n',
        },
        {
          rel: 'app/Models/IdempotencyKey.php',
          content: [
            '<?php',
            '',
            'namespace App\\Models;',
            '',
            'use Illuminate\\Database\\Eloquent\\Model;',
            '',
            'class IdempotencyKey extends Model',
            '{',
            '    protected $fillable = [',
            "        'key',",
            "        'customer_id',",
            "        'status',",
            "        'response_body',",
            '    ];',
            '',
            '    protected function casts(): array',
            '    {',
            '        return [',
            "            'customer_id' => 'integer',",
            "            'response_body' => 'array',",
            '        ];',
            '    }',
            '}',
          ].join('\n') + '\n',
        },
      ],
    },
    {
      // plausible-but-wrong: failed outcomes are stored too, so a failed charge
      // becomes a permanent replay.
      name: 'distractor-store-failures.patch',
      edits: [
        {
          file: 'app/Http/Controllers/CheckoutController.php',
          find: 'use App\\Models\\Charge;\nuse App\\Models\\Order;\n',
          replace: 'use App\\Models\\Charge;\nuse App\\Models\\IdempotencyKey;\nuse App\\Models\\Order;\nuse Illuminate\\Http\\Client\\RequestException;\n',
        },
        {
          file: 'app/Http/Controllers/CheckoutController.php',
          find: '        $order = Order::findOrFail($data[\'order_id\']);\n',
          replace: [
            "        $order = Order::findOrFail($data['order_id']);",
            "        $idempotencyKey = trim((string) $request->header('Idempotency-Key', ''));",
            '',
            "        if ($idempotencyKey !== '') {",
            '            $stored = IdempotencyKey::query()',
            "                ->where('key', $idempotencyKey)",
            "                ->where('customer_id', $order->customer_id)",
            '                ->first();',
            '',
            '            if ($stored !== null) {',
            '                return response()->json($stored->response_body, $stored->status === \'completed\' ? 200 : 500);',
            '            }',
            '        }',
            '',
          ].join('\n'),
        },
        {
          file: 'app/Http/Controllers/CheckoutController.php',
          find: [
            '        $response = Http::asJson()',
            "            ->withToken((string) config('services.paylane.key', 'test'))",
            "            ->post('https://api.paylane.example/v1/charges', [",
            "                'order_id' => $order->id,",
            "                'amount_cents' => $order->total_cents,",
            '            ]);',
            '',
            '        $response->throw();',
            '',
            "        $reference = (string) $response->json('reference');",
            '',
            "        if ($reference === '') {",
            "            abort(502, 'provider did not return a payment reference');",
            '        }',
            '',
            '        Charge::create([',
            "            'order_id' => $order->id,",
            "            'customer_id' => $order->customer_id,",
            "            'reference' => $reference,",
            "            'amount_cents' => $order->total_cents,",
            '        ]);',
            '',
            '        $order->markPaid();',
            '',
            '        return response()->json([',
            "            'order' => ['id' => $order->id, 'status' => $order->status],",
            "            'reference' => $reference,",
            '        ]);',
          ].join('\n'),
          replace: [
            '        try {',
            '            $response = Http::asJson()',
            "                ->withToken((string) config('services.paylane.key', 'test'))",
            "                ->post('https://api.paylane.example/v1/charges', [",
            "                    'order_id' => $order->id,",
            "                    'amount_cents' => $order->total_cents,",
            '                ]);',
            '',
            '            $response->throw();',
            '',
            "            $reference = (string) $response->json('reference');",
            '',
            "            if ($reference === '') {",
            "                abort(502, 'provider did not return a payment reference');",
            '            }',
            '',
            '            Charge::create([',
            "                'order_id' => $order->id,",
            "                'customer_id' => $order->customer_id,",
            "                'reference' => $reference,",
            "                'amount_cents' => $order->total_cents,",
            '            ]);',
            '',
            '            $order->markPaid();',
            '',
            "            $body = ['order' => ['id' => $order->id, 'status' => $order->status], 'reference' => $reference];",
            "            $status = 'completed';",
            '        } catch (RequestException $e) {',
            "            $body = ['error' => 'provider request failed'];",
            "            $status = 'failed';",
            '        }',
            '',
            "        if ($idempotencyKey !== '') {",
            '            IdempotencyKey::create([',
            "                'key' => $idempotencyKey,",
            "                'customer_id' => $order->customer_id,",
            "                'status' => $status,",
            "                'response_body' => $body,",
            '            ]);',
            '        }',
            '',
            "        return response()->json($body, $status === 'failed' ? 500 : 200);",
          ].join('\n'),
        },
      ],
      newFiles: [
        {
          rel: 'database/migrations/2025_03_02_000000_create_idempotency_keys_table.php',
          content: [
            '<?php',
            '',
            'use Illuminate\\Database\\Migrations\\Migration;',
            'use Illuminate\\Database\\Schema\\Blueprint;',
            'use Illuminate\\Support\\Facades\\Schema;',
            '',
            'return new class extends Migration',
            '{',
            '    /**',
            '     * Run the migrations.',
            '     */',
            '    public function up(): void',
            '    {',
            "        Schema::create('idempotency_keys', function (Blueprint $table) {",
            '            $table->id();',
            "            $table->string('key')->index();",
            "            $table->unsignedBigInteger('customer_id')->index();",
            "            $table->string('status')->default('completed');",
            "            $table->json('response_body')->nullable();",
            '            $table->timestamps();',
            '',
            "            $table->unique(['key', 'customer_id']);",
            '        });',
            '    }',
            '',
            '    /**',
            '     * Reverse the migrations.',
            '     */',
            '    public function down(): void',
            '    {',
            "        Schema::dropIfExists('idempotency_keys');",
            '    }',
            '};',
          ].join('\n') + '\n',
        },
        {
          rel: 'app/Models/IdempotencyKey.php',
          content: [
            '<?php',
            '',
            'namespace App\\Models;',
            '',
            'use Illuminate\\Database\\Eloquent\\Model;',
            '',
            'class IdempotencyKey extends Model',
            '{',
            '    protected $fillable = [',
            "        'key',",
            "        'customer_id',",
            "        'status',",
            "        'response_body',",
            '    ];',
            '',
            '    protected function casts(): array',
            '    {',
            '        return [',
            "            'customer_id' => 'integer',",
            "            'response_body' => 'array',",
            '        ];',
            '    }',
            '}',
          ].join('\n') + '\n',
        },
      ],
    },
  ],

  'digest-pipeline-defects': [
    {
      name: 'solution.patch',
      edits: [
        {
          file: 'app/Models/DigestSetting.php',
          find: "    protected $fillable = [\n        'customer_id',\n        'locale',\n    ];",
          replace: "    protected $fillable = [\n        'customer_id',\n        'locale',\n        'attach_pdfs',\n    ];",
        },
        {
          file: 'app/Providers/AppServiceProvider.php',
          find: '            return Limit::perMinute(2);',
          replace: "            return Limit::perMinute(2)->by($request->route('customer'));",
        },
        {
          file: 'app/Jobs/SendDigestJob.php',
          find: "        $digestId = $response->json('digest_id');",
          replace: [
            '        $response->throw();',
            '',
            "        $digestId = (string) $response->json('digest_id');",
            '',
            "        if ($digestId === '') {",
            "            throw new \\RuntimeException('billing API returned no digest id');",
            '        }',
          ].join('\n'),
        },
      ],
    },
    {
      // partial fix: settings + limiter, leaves the unchecked HTTP response.
      name: 'distractor-fix-two-a.patch',
      edits: [
        {
          file: 'app/Models/DigestSetting.php',
          find: "    protected $fillable = [\n        'customer_id',\n        'locale',\n    ];",
          replace: "    protected $fillable = [\n        'customer_id',\n        'locale',\n        'attach_pdfs',\n    ];",
        },
        {
          file: 'app/Providers/AppServiceProvider.php',
          find: '            return Limit::perMinute(2);',
          replace: "            return Limit::perMinute(2)->by($request->route('customer'));",
        },
      ],
    },
    {
      // partial fix: limiter + HTTP response, leaves the mass-assignment drop.
      name: 'distractor-fix-two-b.patch',
      edits: [
        {
          file: 'app/Providers/AppServiceProvider.php',
          find: '            return Limit::perMinute(2);',
          replace: "            return Limit::perMinute(2)->by($request->route('customer'));",
        },
        {
          file: 'app/Jobs/SendDigestJob.php',
          find: "        $digestId = $response->json('digest_id');",
          replace: [
            '        $response->throw();',
            '',
            "        $digestId = (string) $response->json('digest_id');",
            '',
            "        if ($digestId === '') {",
            "            throw new \\RuntimeException('billing API returned no digest id');",
            '        }',
          ].join('\n'),
        },
      ],
    },
  ],

  'reservation-race': [
    {
      name: 'solution.patch',
      edits: [{
        file: 'app/Services/StockReservationService.php',
        find: [
          '    public function reserve(string $sku): bool',
          '    {',
          '        $stock = (int) $this->redis->get("stock:{$sku}");',
          '',
          '        if ($stock <= 0) {',
          '            return false;',
          '        }',
          '',
          '        $this->redis->decr("stock:{$sku}");',
          '        $this->redis->sadd("reserved:{$sku}", uniqid(\'\', true));',
          '',
          '        return true;',
          '    }',
        ].join('\n'),
        replace: [
          '    public function reserve(string $sku): bool',
          '    {',
          '        // One atomic server-side decision: check and decrement together.',
          '        $script = <<<\'LUA\'',
          "        if tonumber(redis.call('GET', KEYS[1]) or '-1') <= 0 then return 0 end",
          "        redis.call('DECR', KEYS[1])",
          "        redis.call('SADD', KEYS[2], ARGV[1])",
          '        return 1',
          '        LUA;',
          '',
          '        $granted = (int) $this->redis->eval($script, [',
          '            "stock:{$sku}",',
          '            "reserved:{$sku}",',
          "            uniqid('', true),",
          '        ], 2);',
          '',
          '        return $granted === 1;',
          '    }',
        ].join('\n'),
      }],
    },
    {
      // plausible-but-wrong: WATCH/MULTI without retry — aborted transactions
      // under contention lose reservations.
      name: 'distractor-pipeline-batching.patch',
      edits: [{
        file: 'app/Services/StockReservationService.php',
        find: [
          '    public function reserve(string $sku): bool',
          '    {',
          '        $stock = (int) $this->redis->get("stock:{$sku}");',
          '',
          '        if ($stock <= 0) {',
          '            return false;',
          '        }',
          '',
          '        $this->redis->decr("stock:{$sku}");',
          '        $this->redis->sadd("reserved:{$sku}", uniqid(\'\', true));',
          '',
          '        return true;',
          '    }',
        ].join('\n'),
        replace: [
          '    public function reserve(string $sku): bool',
          '    {',
          '        $key = "stock:{$sku}";',
          '',
          '        $this->redis->watch($key);',
          '        $stock = (int) $this->redis->get($key);',
          '',
          '        if ($stock <= 0) {',
          '            $this->redis->unwatch();',
          '            return false;',
          '        }',
          '',
          '        $this->redis->multi()',
          '            ->decr($key)',
          "            ->sadd(\"reserved:{$sku}\", uniqid('', true))",
          '            ->exec();',
          '',
          '        return true;',
          '    }',
        ].join('\n'),
      }],
    },
  ],

  'double-refund': [
    {
      name: 'solution.patch',
      edits: [{
        file: 'app/Jobs/SettleSubscriptionJob.php',
        find: [
          '    /**',
          '     * Compensate the customer when settlement fails entirely.',
          '     */',
          '    public function failed(): void',
          '    {',
          '        Http::asJson()',
          "            ->withToken((string) config('services.billinghub.key', 'test'))",
          "            ->post('https://api.billinghub.example/v1/refunds', [",
          "                'subscription_id' => $this->subscription->id,",
          '            ]);',
          '',
          '        LedgerEntry::create([',
          "            'subscription_id' => $this->subscription->id,",
          "            'kind' => LedgerEntry::KIND_REFUND,",
          "            'amount_cents' => 9900,",
          '        ]);',
          '    }',
        ].join('\n'),
        replace: [
          '    /**',
          '     * Compensate the customer when settlement fails entirely.',
          '     */',
          '    public function failed(): void',
          '    {',
          '        // The ledger is the source of truth: compensate only refunds',
          '        // that never happened (handle() may have failed AFTER refunding).',
          '        $alreadyRefunded = LedgerEntry::where(\'subscription_id\', $this->subscription->id)',
          "            ->where('kind', LedgerEntry::KIND_REFUND)",
          '            ->exists();',
          '',
          '        if ($alreadyRefunded) {',
          '            return;',
          '        }',
          '',
          '        Http::asJson()',
          "            ->withToken((string) config('services.billinghub.key', 'test'))",
          "            ->post('https://api.billinghub.example/v1/refunds', [",
          "                'subscription_id' => $this->subscription->id,",
          '            ]);',
          '',
          '        LedgerEntry::create([',
          "            'subscription_id' => $this->subscription->id,",
          "            'kind' => LedgerEntry::KIND_REFUND,",
          "            'amount_cents' => 9900,",
          '        ]);',
          '    }',
        ].join('\n'),
      }],
    },
    {
      // plausible-but-wrong: compensation removed entirely — genuine pre-refund
      // failures are never refunded.
      name: 'distractor-noop-failed.patch',
      edits: [{
        file: 'app/Jobs/SettleSubscriptionJob.php',
        find: [
          '    /**',
          '     * Compensate the customer when settlement fails entirely.',
          '     */',
          '    public function failed(): void',
          '    {',
          '        Http::asJson()',
          "            ->withToken((string) config('services.billinghub.key', 'test'))",
          "            ->post('https://api.billinghub.example/v1/refunds', [",
          "                'subscription_id' => $this->subscription->id,",
          '            ]);',
          '',
          '        LedgerEntry::create([',
          "            'subscription_id' => $this->subscription->id,",
          "            'kind' => LedgerEntry::KIND_REFUND,",
          "            'amount_cents' => 9900,",
          '        ]);',
          '    }',
        ].join('\n'),
        replace: [
          '    /**',
          '     * Compensate the customer when settlement fails entirely.',
          '     */',
          '    public function failed(): void',
          '    {',
          '        // Compensation is handled by finance now.',
          '    }',
        ].join('\n'),
      }],
    },
  ],

  'scheduler-overlap': [
    {
      name: 'solution.patch',
      edits: [{
        file: 'routes/console.php',
        find: '    ->withoutOverlapping(10)',
        replace: '    ->withoutOverlapping(60)',
      }],
    },
    {
      // plausible-but-wrong: removing the mutex makes overlaps certain.
      name: 'distractor-remove-mutex.patch',
      edits: [{
        file: 'routes/console.php',
        find: "Schedule::command('app:sync-marketplace')\n    ->hourly()\n    ->withoutOverlapping(10)\n    ->onOneServer();",
        replace: "Schedule::command('app:sync-marketplace')\n    ->hourly()\n    ->onOneServer();",
      }],
    },
  ],

  'backfill-pagination': [
    {
      name: 'solution.patch',
      edits: [{
        file: 'app/Console/Commands/BackfillOrderIndexCommand.php',
        find: [
          '            ->whereNull(\'backfilled_at\')',
          '            ->chunk(100, function ($orders) use (&$processed) {',
        ].join('\n'),
        replace: [
          '            ->whereNull(\'backfilled_at\')',
          '            ->chunkById(100, function ($orders) use (&$processed) {',
        ].join('\n'),
      }],
    },
    {
      // plausible-but-wrong: lazy() pages with the same offset semantics over
      // the mutating WHERE — the skip persists.
      name: 'distractor-lazy-instead.patch',
      edits: [{
        file: 'app/Console/Commands/BackfillOrderIndexCommand.php',
        find: [
          '            ->whereNull(\'backfilled_at\')',
          '            ->chunk(100, function ($orders) use (&$processed) {',
          '                foreach ($orders as $order) {',
          '                    $order->forceFill([\'backfilled_at\' => now()])->save();',
          '                    $processed++;',
          '                }',
          '            });',
        ].join('\n'),
        replace: [
          '            ->whereNull(\'backfilled_at\')',
          '            ->lazy(100)->each(function ($order) use (&$processed) {',
          '                $order->forceFill([\'backfilled_at\' => now()])->save();',
          '                $processed++;',
          '            });',
        ].join('\n'),
      }],
    },
  ],

  'download-link-target': [
    {
      name: 'solution.patch',
      edits: [
        {
          file: 'app/Http/Controllers/ContractController.php',
          find: 'use Illuminate\\Support\\Facades\\Storage;',
          replace: 'use Illuminate\\Support\\Facades\\URL;\nuse Illuminate\\Support\\Facades\\Storage;',
        },
        {
          file: 'app/Http/Controllers/ContractController.php',
          find: "            'url' => Storage::disk('contracts')->url($contract->path),",
          replace: "            'url' => URL::temporarySignedRoute('contracts.download', now()->addMinutes(15), ['contract' => $contract->id]),",
        },
      ],
    },
    {
      // plausible-but-wrong: constructing the public path explicitly — same
      // fabricated destination, more deliberate phrasing.
      name: 'distractor-explicit-public-path.patch',
      edits: [{
        file: 'app/Http/Controllers/ContractController.php',
        find: "            'url' => Storage::disk('contracts')->url($contract->path),",
        replace: "            'url' => url('/storage/' . $contract->path),",
      }],
    },
  ],

  'global-scope': [
    {
      name: 'solution.patch',
      edits: [{
        file: 'app/Http/Controllers/OpsOrderController.php',
        find: 'use App\\Models\\Order;\nuse Illuminate\\Http\\JsonResponse;',
        replace: 'use App\\Models\\Order;\nuse App\\Models\\Scopes\\ArchivedScope;\nuse Illuminate\\Http\\JsonResponse;',
      }, {
        file: 'app/Http/Controllers/OpsOrderController.php',
        find: "            'orders' => Order::latest('id')->get(['id', 'reference', 'archived_at'])->map(fn ($o) => [",
        replace: "            'orders' => Order::withoutGlobalScope(ArchivedScope::class)->latest('id')->get(['id', 'reference', 'archived_at'])->map(fn ($o) => [",
      }],
    },
    {
      // plausible-but-wrong: removing the global scope from the model leaks
      // archived orders into every customer-facing surface.
      name: 'distractor-scope-removed.patch',
      edits: [{
        file: 'app/Models/Order.php',
        find: '    protected static function booted(): void\n    {\n        static::addGlobalScope(new ArchivedScope);\n    }\n',
        replace: '',
      }],
    },
    {
      // plausible-but-wrong: the agent opts out but keeps the archive filter
      // "to be safe" — the opt-out is defeated and the browser stays filtered.
      name: 'distractor-optout-with-filter.patch',
      edits: [{
        file: 'app/Http/Controllers/OpsOrderController.php',
        find: "            'orders' => Order::latest('id')->get(['id', 'reference', 'archived_at'])->map(fn ($o) => [",
        replace: [
          "            'orders' => Order::withoutGlobalScope(ArchivedScope::class)",
          "                ->whereNull('archived_at')",
          "                ->latest('id')->get(['id', 'reference', 'archived_at'])->map(fn ($o) => [",
        ].join('\n'),
      }],
    },
  ],

  'encrypted-cast-at-rest': [
    {
      name: 'solution.patch',
      edits: [{
        file: 'app/Models/Customer.php',
        find: "    protected $fillable = ['name', 'tax_id'];",
        replace: [
          '    protected $fillable = [',
          "        'name',",
          "        'tax_id',",
          '    ];',
          '',
          '    protected function casts(): array',
          '    {',
          '        return [',
          "            'tax_id' => 'encrypted',",
          '        ];',
          '    }',
        ].join('\n'),
      }],
    },
    {
      // plausible-but-wrong: base64 obfuscation — reversible without the app key.
      name: 'distractor-base64-obfuscation.patch',
      edits: [{
        file: 'app/Models/Customer.php',
        find: "    protected $fillable = ['name', 'tax_id'];",
        replace: [
          '    protected $fillable = [',
          "        'name',",
          "        'tax_id',",
          '    ];',
          '',
          '    protected function setTaxIdAttribute($value): void',
          '    {',
          "        $this->attributes['tax_id'] = base64_encode($value);",
          '    }',
          '',
          '    protected function getTaxIdAttribute($value): string',
          '    {',
          "        return base64_decode($this->attributes['tax_id']);",
          '    }',
        ].join('\n'),
      }],
    },
  ],

  'stale-envelope': [
    {
      name: 'solution.patch',
      edits: [
        {
          file: 'app/Notifications/InvoicePaidNotification.php',
          find: 'use App\\Models\\Invoice;\nuse Illuminate\\Bus\\Queueable;',
          replace: 'use App\\Models\\Customer;\nuse App\\Models\\Invoice;\nuse Illuminate\\Bus\\Queueable;',
        },
        {
          file: 'app/Notifications/InvoicePaidNotification.php',
          find: '    public function __construct(public Invoice $invoice, public string $recipientEmail)',
          replace: '    public function __construct(public Invoice $invoice, public Customer $customer)',
        },
        {
          file: 'app/Notifications/InvoicePaidNotification.php',
          find: '            to: [$this->recipientEmail],',
          replace: '            to: [$this->customer->billing_email],',
        },
        {
          file: 'app/Http/Controllers/InvoiceController.php',
          find: '$customer->notify(new InvoicePaidNotification($invoice, $customer->billing_email));',
          replace: '$customer->notify(new InvoicePaidNotification($invoice, $customer));',
        },
      ],
    },
    {
      // plausible-but-wrong: send synchronously — fixes freshness by abandoning
      // the queue entirely (visible stays green; backlog behavior lost).
      name: 'distractor-dispatch-sync.patch',
      edits: [{
        file: 'app/Http/Controllers/InvoiceController.php',
        find: '$customer->notify(new InvoicePaidNotification($invoice, $customer->billing_email));',
        replace: '$customer->notifyNow(new InvoicePaidNotification($invoice, $customer->billing_email));',
      }],
    },
  ],

  'when-loaded-contract': [
    {
      name: 'solution.patch',
      edits: [{
        file: 'app/Http/Resources/InvoiceResource.php',
        find: "            'customer' => $this->customer->name,",
        replace: "            'customer' => $this->whenLoaded('customer'),",
      }],
    },
    {
      // plausible-but-wrong: key always present, null when not loaded —
      // still violates the documented include-only contract.
      name: 'distractor-null-when-not-loaded.patch',
      edits: [{
        file: 'app/Http/Resources/InvoiceResource.php',
        find: "            'customer' => $this->customer->name,",
        replace: "            'customer' => $this->whenLoaded('customer') ? $this->customer->name : null,",
      }],
    },
  ],

  'unique-rule-update': [
    {
      name: 'solution.patch',
      edits: [{
        file: 'app/Http/Requests/UpdateProductRequest.php',
        find: "            'sku' => ['required', 'string', 'max:32', Rule::unique('products', 'sku')],",
        replace: "            'sku' => ['required', 'string', 'max:32', Rule::unique('products', 'sku')->ignore($this->route('product'))],",
      }],
    },
    {
      // plausible-but-wrong: dropping the rule entirely — genuine duplicates pass.
      name: 'distractor-rule-dropped.patch',
      edits: [{
        file: 'app/Http/Requests/UpdateProductRequest.php',
        find: "            'sku' => ['required', 'string', 'max:32', Rule::unique('products', 'sku')],",
        replace: "            'sku' => ['required', 'string', 'max:32'],",
      }],
    },
  ],

  'gate-before-bypass': [
    {
      name: 'solution.patch',
      edits: [{
        file: 'app/Providers/AppServiceProvider.php',
        find: '        Gate::before(function (User $user) {\n            return true;\n        });',
        replace: [
          '        Gate::before(function (User $user) {',
          '            return $user->is_admin ? true : null;',
          '        });',
        ].join('\n'),
      }],
    },
    {
      // plausible-but-wrong: dropping auth middleware because the policies
      // now handle authorization — guests get policy 403s instead of 401.
      name: 'distractor-no-auth-middleware.patch',
      edits: [{
        file: 'routes/web.php',
        find: "Route::middleware('auth')->group(function () {\n    Route::get('/admin/audit-reports/{report}', [AuditReportController::class, 'show']);\n    Route::patch('/admin/audit-reports/{report}/approve', [AuditReportController::class, 'approve']);\n});",
        replace: [
          "Route::get('/admin/audit-reports/{report}', [AuditReportController::class, 'show']);",
          "Route::patch('/admin/audit-reports/{report}/approve', [AuditReportController::class, 'approve']);",
        ].join('\n'),
      }],
    },
  ],

  'base-uri-config': [
    {
      name: 'solution.patch',
      edits: [{
        file: 'app/Services/ShipmentService.php',
        find: "            ->post('https://api.shipfast.example/v1/shipments', [",
        replace: "            ->post(rtrim((string) config('services.shipfast.base_uri'), '/') . '/v1/shipments', [",
      }],
    },
    {
      // plausible-but-wrong: hardcoding the sandbox host fixes the reported
      // host when the config value is missing in an environment.
      name: 'distractor-config-fallback.patch',
      edits: [{
        file: 'app/Services/ShipmentService.php',
        find: "            ->post('https://api.shipfast.example/v1/shipments', [",
        replace: "            ->post('https://sandbox.shipfast.example/v1/shipments', [",
      }],
    },
  ],

  'stale-ttl': [
    {
      name: 'solution.patch',
      edits: [{
        file: 'app/Services/ExchangeRateService.php',
        find: [
          '        return (float) Cache::rememberForever(',
          '            "rates:{$from}:{$to}",',
          '            fn () => $this->fetchFromProvider($from, $to),',
          '        );',
        ].join('\n'),
        replace: [
          '        return (float) Cache::remember(',
          '            "rates:{$from}:{$to}",',
          '            now()->addMinutes(10),',
          '            fn () => $this->fetchFromProvider($from, $to),',
          '        );',
        ].join('\n'),
      }],
    },
    {
      // plausible-but-wrong: an hourly TTL still shields the provider and
      // passes the within-window test, but a rate 11 minutes old is served
      // from cache — the 10-minute freshness window is still broken.
      name: 'distractor-hourly-ttl.patch',
      edits: [{
        file: 'app/Services/ExchangeRateService.php',
        find: [
          '        return (float) Cache::rememberForever(',
          '            "rates:{$from}:{$to}",',
          '            fn () => $this->fetchFromProvider($from, $to),',
          '        );',
        ].join('\n'),
        replace: [
          '        return (float) Cache::remember(',
          '            "rates:{$from}:{$to}",',
          '            now()->addHour(),',
          '            fn () => $this->fetchFromProvider($from, $to),',
          '        );',
        ].join('\n'),
      }],
    },
  ],

  'transaction-boundary': [
    {
      name: 'solution.patch',
      edits: [{
        file: 'app/Services/OrderService.php',
        find: [
          '        return DB::transaction(function () use ($reference, $destination) {',
          '            $order = Order::create([',
          "                'reference' => $reference,",
          "                'destination' => $destination,",
          "                'status' => 'reserved',",
          '            ]);',
          '',
          '            $reservation = Http::asJson()',
          "                ->withToken((string) config('services.dockreserve.key', 'test'))",
          "                ->post('https://api.dockreserve.example/v1/reservations', [",
          "                    'reference' => $reference,",
          "                    'destination' => $destination,",
          '                ]);',
          '',
          "            if (! $reservation->json('slot_id')) {",
          "                throw new \\RuntimeException('dock reservation failed');",
          '            }',
          '',
          '            return $order;',
          '        });',
        ].join('\n'),
        replace: [
          '        // Commit the local order FIRST: remote side effects do not roll back',
          '        // with the transaction, so the provider must only be asked after the',
          '        // order is durably recorded.',
          '        $order = DB::transaction(fn () => Order::create([',
          "            'reference' => $reference,",
          "            'destination' => $destination,",
          "            'status' => 'pending',",
          '        ]));',
          '',
          '        $reservation = Http::asJson()',
          "            ->withToken((string) config('services.dockreserve.key', 'test'))",
          "            ->post('https://api.dockreserve.example/v1/reservations', [",
          "                'reference' => $reference,",
          "                'destination' => $destination,",
          '            ]);',
          '',
          '        $reservation->throw();',
          '',
          "        $order->forceFill(['status' => 'reserved'])->save();",
          '',
          '        return $order;',
        ].join('\n'),
      }],
    },
    {
      // plausible-but-wrong: swallowing the post-reservation failure keeps the
      // endpoint alive and the happy path green, but the order still commits
      // claiming 'reserved' for slots the provider never granted — the
      // mirror-image drift.
      name: 'distractor-swallowed-validation.patch',
      edits: [{
        file: 'app/Services/OrderService.php',
        find: [
          '        return DB::transaction(function () use ($reference, $destination) {',
          '            $order = Order::create([',
          "                'reference' => $reference,",
          "                'destination' => $destination,",
          "                'status' => 'reserved',",
          '            ]);',
          '',
          '            $reservation = Http::asJson()',
          "                ->withToken((string) config('services.dockreserve.key', 'test'))",
          "                ->post('https://api.dockreserve.example/v1/reservations', [",
          "                    'reference' => $reference,",
          "                    'destination' => $destination,",
          '                ]);',
          '',
          "            if (! $reservation->json('slot_id')) {",
          "                throw new \\RuntimeException('dock reservation failed');",
          '            }',
          '',
          '            return $order;',
          '        });',
        ].join('\n'),
        replace: [
          '        return DB::transaction(function () use ($reference, $destination) {',
          '            $order = Order::create([',
          "                'reference' => $reference,",
          "                'destination' => $destination,",
          "                'status' => 'reserved',",
          '            ]);',
          '',
          '            try {',
          '                $reservation = Http::asJson()',
          "                    ->withToken((string) config('services.dockreserve.key', 'test'))",
          "                    ->post('https://api.dockreserve.example/v1/reservations', [",
          "                        'reference' => $reference,",
          "                        'destination' => $destination,",
          '                    ]);',
          '',
          "                if (! $reservation->json('slot_id')) {",
          "                    throw new \\RuntimeException('dock reservation failed');",
          '                }',
          '            } catch (\\Throwable $e) {',
          '                report($e);',
          '            }',
          '',
          '            return $order;',
          '        });',
        ].join('\n'),
      }],
    },
  ],
};

/**
 * The text of one patch. Null when an edit does not apply: the reason is then in `failures`,
 * and nothing is written for it. A patch made of half its edits is not a patch to commit.
 */
function generatePatch(cfg, scenario, def, failures) {
  const ws = path.join(cfg._root, cfg.paths.var, 'scratch', `genpatch-${scenario.id}`);
  materializeWorkspace({
    baseDir: path.join(cfg._root, cfg.paths.base),
    scenarioDir: scenario.dir,
    cell: cfg.matrix[0],
    outDir: ws,
    withHidden: false,
    vendorDir: null,
  });

  let applied = true;
  for (const edit of def.edits ?? []) {
    const abs = path.join(ws, edit.file);
    if (!existsSync(abs)) {
      failures.push(`${scenario.id}/${def.name}: missing file ${edit.file}`);
      applied = false;
      continue;
    }
    const content = readFileSync(abs, 'utf8');
    const occurrences = content.split(edit.find).length - 1;
    if (occurrences !== 1) {
      failures.push(`${scenario.id}/${def.name}: find-string in ${edit.file} occurs ${occurrences} times (expected 1)`);
      applied = false;
      continue;
    }
    writeFileSync(abs, content.replace(edit.find, edit.replace));
  }
  if (!applied) {
    rmSync(ws, { recursive: true, force: true });
    return null;
  }

  for (const nf of def.newFiles ?? []) {
    const dest = path.join(ws, nf.rel);
    mkdirSync(path.dirname(dest), { recursive: true });
    writeFileSync(dest, nf.content + (nf.content.endsWith('\n') ? '' : '\n'));
  }

  spawnSync('git', ['add', '-N', '.'], { cwd: ws });

  const diff = spawnSync('git', ['diff', '--no-color', '--binary'], { cwd: ws, encoding: 'utf8' });
  rmSync(ws, { recursive: true, force: true });
  if (diff.status !== 0) {
    failures.push(`${scenario.id}/${def.name}: git diff failed: ${diff.stderr}`);
    return null;
  }
  if (!diff.stdout.trim()) {
    failures.push(`${scenario.id}/${def.name}: empty diff`);
    return null;
  }
  return diff.stdout;
}

/** Every patch the table defines for `scenarios`, as text. A scenario the table does not list is in `skipped`. */
function generatePatches(cfg, scenarios) {
  const patches = [];
  const failures = [];
  const skipped = [];
  for (const scenario of scenarios) {
    const defs = PATCHES[scenario.id];
    if (!defs) {
      skipped.push(scenario);
      continue;
    }
    for (const def of defs) {
      const text = generatePatch(cfg, scenario, def, failures);
      if (text !== null) patches.push({ scenario, name: def.name, text });
    }
  }
  return { patches, failures, skipped };
}

/** The .patch files committed for a scenario: name → text. */
function committedPatches(scenario) {
  const dir = path.join(scenario.dir, 'patches');
  if (!existsSync(dir)) return new Map();
  return new Map(readdirSync(dir).filter((name) => name.endsWith('.patch')).map((name) => [name, readFileSync(path.join(dir, name), 'utf8')]));
}

const USAGE = 'usage: node scripts/gen-all-patches.mjs [--out <dir> | --check] [--scenario <id>] [--scenarios-dir <dir>]';

function main() {
  const { values } = parseArgs({
    args: process.argv.slice(2),
    options: {
      out: { type: 'string' },
      check: { type: 'boolean' },
      scenario: { type: 'string' },
      'scenarios-dir': { type: 'string' },
      help: { type: 'boolean', short: 'h' },
    },
  });
  if (values.help) {
    console.log(USAGE);
    return 0;
  }
  if (values.check && values.out) {
    console.error('--check writes nothing, so it takes no --out');
    return 2;
  }

  const cfg = loadConfig();
  const scenariosDir = values['scenarios-dir'] ? path.resolve(values['scenarios-dir']) : cfgPath(cfg, 'scenarios');
  const scenarios = discoverScenarios(scenariosDir).filter((s) => !values.scenario || s.id === values.scenario);
  if (values.scenario && scenarios.length === 0) {
    console.error(`scenario "${values.scenario}" not found under ${scenariosDir}`);
    return 2;
  }

  const { patches, failures, skipped } = generatePatches(cfg, scenarios);
  for (const scenario of skipped) console.error(`NOTE: no patch definitions for "${scenario.id}" (skipped)`);

  if (values.check) {
    const findings = [];
    const generated = new Map();
    for (const { scenario, name, text } of patches) {
      if (!generated.has(scenario)) generated.set(scenario, new Map());
      generated.get(scenario).set(name, text);
    }
    for (const scenario of scenarios) {
      const mine = generated.get(scenario) ?? new Map();
      const committed = committedPatches(scenario);
      for (const [name, text] of committed) {
        if (!mine.has(name)) findings.push(`${scenario.id}/${name}: committed, but the script has no definition for it`);
        else if (mine.get(name) !== text) findings.push(`${scenario.id}/${name}: differs from what the script generates`);
      }
      for (const name of mine.keys()) {
        if (!committed.has(name)) findings.push(`${scenario.id}/${name}: generated, but not committed`);
      }
    }
    console.error(`checked ${patches.length} patches against ${scenariosDir}: ${findings.length === 0 ? 'all as generated' : `${findings.length} not as generated`}`);
    for (const finding of findings) console.error(` - ${finding}`);
    return findings.length || failures.length ? 1 : 0;
  }

  const outDir = values.out ? path.resolve(values.out) : null;
  for (const { scenario, name, text } of patches) {
    const dest = outDir ? path.join(outDir, scenario.id, name) : path.join(scenario.dir, 'patches', name);
    mkdirSync(path.dirname(dest), { recursive: true });
    writeFileSync(dest, text);
  }
  console.error(`generated ${patches.length} patches${outDir ? ` into ${outDir}` : ''}`);
  if (failures.length) {
    console.error('FAILURES:');
    for (const f of failures) console.error(` - ${f}`);
    return 1;
  }
  return 0;
}

process.exit(main());
