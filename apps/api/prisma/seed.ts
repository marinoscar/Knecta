import { PrismaClient } from '@prisma/client';

const prisma = new PrismaClient();

// =============================================================================
// Seed Data Definitions
// =============================================================================

const ROLES = [
  {
    name: 'admin',
    description: 'Full system access - manage users, roles, and all settings',
  },
  {
    name: 'contributor',
    description: 'Standard user - can manage own settings and future features',
  },
  {
    name: 'viewer',
    description: 'Can view content, ask questions and manage own settings',
  },
] as const;

const PERMISSIONS = [
  // System settings
  { name: 'system_settings:read', description: 'Read system settings' },
  { name: 'system_settings:write', description: 'Modify system settings' },

  // User settings
  { name: 'user_settings:read', description: 'Read own user settings' },
  { name: 'user_settings:write', description: 'Modify own user settings' },

  // Users management
  { name: 'users:read', description: 'View user list and details' },
  { name: 'users:write', description: 'Modify user accounts' },

  // RBAC management
  { name: 'rbac:manage', description: 'Manage roles and permissions' },

  // Allowlist management
  { name: 'allowlist:read', description: 'View allowlisted emails' },
  { name: 'allowlist:write', description: 'Manage allowlisted emails' },

  // Storage management
  { name: 'storage:read', description: 'Read object metadata, get download URLs' },
  { name: 'storage:write', description: 'Upload, update metadata' },
  { name: 'storage:delete_any', description: 'Admin: delete any object' },

  // Connections management
  { name: 'connections:read', description: 'View database connections' },
  { name: 'connections:write', description: 'Create and edit database connections' },
  { name: 'connections:delete', description: 'Delete database connections' },
  { name: 'connections:test', description: 'Test database connections' },

  // Semantic models management
  { name: 'semantic_models:read', description: 'View semantic models' },
  { name: 'semantic_models:write', description: 'Create and edit semantic models' },
  { name: 'semantic_models:delete', description: 'Delete semantic models' },
  { name: 'semantic_models:generate', description: 'Run AI agent to generate semantic models' },

  // Ontologies management
  { name: 'ontologies:read', description: 'View ontologies' },
  { name: 'ontologies:write', description: 'Create ontologies' },
  { name: 'ontologies:delete', description: 'Delete ontologies' },

  // Data agent management
  { name: 'data_agent:read', description: 'View data agent chats and messages' },
  { name: 'data_agent:write', description: 'Create chats and send messages to data agent' },
  { name: 'data_agent:delete', description: 'Delete data agent chats' },
  { name: 'data_agent:share', description: 'Make public links to own data agent chats' },
  { name: 'data_agent:diagnostics', description: 'Read every user\'s answers and export answers and diagnostics' },

  // AI usage
  { name: 'ai_usage:read', description: 'View and export the AI usage of all users' },

  // Data import management
  { name: 'data_imports:read', description: 'View data imports' },
  { name: 'data_imports:write', description: 'Create and manage data imports' },
  { name: 'data_imports:delete', description: 'Delete data imports' },

  // LLM Providers management
  { name: 'llm_providers:read', description: 'View LLM provider configurations' },
  { name: 'llm_providers:write', description: 'Create, update, and manage LLM providers' },
  { name: 'llm_providers:delete', description: 'Delete LLM provider configurations' },

  // OAuth clients (MCP hosted clients)
  { name: 'oauth_clients:read', description: 'View OAuth clients for AI apps (MCP)' },
  { name: 'oauth_clients:write', description: 'Create and manage OAuth clients for AI apps (MCP)' },

  // Benchmarks (Admin only; running one spends LLM budget)
  { name: 'benchmarks:read', description: 'View benchmarks, suites and scorecards' },
  { name: 'benchmarks:run', description: 'Start and manage benchmarks and suites (spends LLM budget)' },
] as const;

// Role to permissions mapping
const ROLE_PERMISSIONS: Record<string, string[]> = {
  admin: [
    'system_settings:read',
    'system_settings:write',
    'user_settings:read',
    'user_settings:write',
    'users:read',
    'users:write',
    'rbac:manage',
    'allowlist:read',
    'allowlist:write',
    'storage:read',
    'storage:write',
    'storage:delete_any',
    'connections:read',
    'connections:write',
    'connections:delete',
    'connections:test',
    'semantic_models:read',
    'semantic_models:write',
    'semantic_models:delete',
    'semantic_models:generate',
    'ontologies:read',
    'ontologies:write',
    'ontologies:delete',
    'data_agent:read',
    'data_agent:write',
    'data_agent:delete',
    'data_agent:share',
    'data_agent:diagnostics',
    'ai_usage:read',
    'data_imports:read',
    'data_imports:write',
    'data_imports:delete',
    'llm_providers:read',
    'llm_providers:write',
    'llm_providers:delete',
    'oauth_clients:read',
    'oauth_clients:write',
    'benchmarks:read',
    'benchmarks:run',
  ],
  contributor: [
    'user_settings:read',
    'user_settings:write',
    'storage:read',
    'storage:write',
    'connections:read',
    'connections:write',
    'connections:delete',
    'connections:test',
    'semantic_models:read',
    'semantic_models:write',
    'semantic_models:delete',
    'semantic_models:generate',
    'ontologies:read',
    'ontologies:write',
    'ontologies:delete',
    'data_agent:read',
    'data_agent:write',
    'data_agent:delete',
    'data_agent:share',
    'data_imports:read',
    'data_imports:write',
    'data_imports:delete',
    'llm_providers:read',
  ],
  viewer: [
    'user_settings:read',
    'user_settings:write',
    'storage:read',
    'connections:read',
    'semantic_models:read',
    'ontologies:read',
    'data_agent:read',
    'data_agent:write',
    'data_agent:delete',
    'data_imports:read',
    'llm_providers:read',
  ],
};

// Default system settings
const DEFAULT_SYSTEM_SETTINGS = {
  ui: {
    allowUserThemeOverride: true,
  },
  features: {},
};

// =============================================================================
// Seed Functions
// =============================================================================

async function seedRoles() {
  console.log('Seeding roles...');

  for (const role of ROLES) {
    await prisma.role.upsert({
      where: { name: role.name },
      update: { description: role.description },
      create: role,
    });
  }

  console.log(`✓ Seeded ${ROLES.length} roles`);
}

async function seedPermissions() {
  console.log('Seeding permissions...');

  for (const permission of PERMISSIONS) {
    await prisma.permission.upsert({
      where: { name: permission.name },
      update: { description: permission.description },
      create: permission,
    });
  }

  console.log(`✓ Seeded ${PERMISSIONS.length} permissions`);
}

async function seedRolePermissions() {
  console.log('Seeding role-permission mappings...');

  let count = 0;

  for (const [roleName, permissionNames] of Object.entries(ROLE_PERMISSIONS)) {
    const role = await prisma.role.findUnique({ where: { name: roleName } });
    if (!role) continue;

    for (const permissionName of permissionNames) {
      const permission = await prisma.permission.findUnique({
        where: { name: permissionName },
      });
      if (!permission) continue;

      await prisma.rolePermission.upsert({
        where: {
          roleId_permissionId: {
            roleId: role.id,
            permissionId: permission.id,
          },
        },
        update: {},
        create: {
          roleId: role.id,
          permissionId: permission.id,
        },
      });
      count++;
    }
  }

  console.log(`✓ Seeded ${count} role-permission mappings`);
}

async function seedSystemSettings() {
  console.log('Seeding system settings...');

  await prisma.systemSettings.upsert({
    where: { key: 'global' },
    update: {}, // Don't overwrite existing settings
    create: {
      key: 'global',
      value: DEFAULT_SYSTEM_SETTINGS,
      version: 1,
    },
  });

  console.log('✓ Seeded default system settings');
}

async function seedInitialAdminAllowlist() {
  console.log('Seeding initial admin allowlist...');

  const initialAdminEmail = process.env.INITIAL_ADMIN_EMAIL;
  if (initialAdminEmail) {
    await prisma.allowedEmail.upsert({
      where: { email: initialAdminEmail.toLowerCase() },
      update: {},
      create: {
        email: initialAdminEmail.toLowerCase(),
        notes: 'Initial admin (auto-seeded)',
      },
    });
    console.log(`✓ Added ${initialAdminEmail} to allowlist`);
  } else {
    console.log('⊘ INITIAL_ADMIN_EMAIL not set, skipping allowlist seed');
  }
}

// =============================================================================
// Main Seed Function
// =============================================================================

async function main() {
  console.log('Starting database seed...\n');

  await seedRoles();
  await seedPermissions();
  await seedRolePermissions();
  await seedSystemSettings();
  await seedInitialAdminAllowlist();

  console.log('\n✓ Database seeding completed successfully');
}

main()
  .catch((e) => {
    console.error('Seed error:', e);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
