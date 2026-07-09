-- Extensions (run once; idempotent)
create extension if not exists vector;
create extension if not exists pg_trgm;

-- ============================================================
-- Tables
-- ============================================================

create table if not exists documents (
  id         uuid primary key default gen_random_uuid(),
  title      text not null,
  source     text,
  doc_type   text,
  metadata   jsonb default '{}',
  created_at timestamptz default now()
);
grant all on table public.documents to anon, authenticated, service_role;

create table if not exists chunks (
  id          uuid primary key default gen_random_uuid(),
  document_id uuid references documents(id) on delete cascade,
  parent_id   uuid references chunks(id) on delete cascade,
  content     text not null,
  embedding   vector(768),
  chunk_index integer,
  is_parent   boolean default false,
  token_count integer,
  metadata    jsonb default '{}'
);
grant all on table public.chunks to anon, authenticated, service_role;

create index if not exists chunks_embedding_idx
  on chunks using ivfflat (embedding vector_cosine_ops) with (lists = 100);
-- NOTE: IVFFlat requires data to train centroids. Run REINDEX after loading initial documents,
-- or switch to HNSW (incremental) for small datasets: 'using hnsw (embedding vector_cosine_ops)'
create index if not exists chunks_trgm_idx
  on chunks using gin (content gin_trgm_ops);
create index if not exists chunks_document_id_idx on chunks (document_id);
create index if not exists chunks_parent_id_idx   on chunks (parent_id);

create table if not exists entities (
  id             uuid primary key default gen_random_uuid(),
  name           text not null,
  canonical_name text not null,
  entity_type    text not null,
  description    text,
  embedding      vector(768),
  source_doc_ids uuid[] default '{}',
  metadata       jsonb default '{}'
);
grant all on table public.entities to anon, authenticated, service_role;

create index if not exists entities_embedding_idx
  on entities using ivfflat (embedding vector_cosine_ops) with (lists = 50);
create index if not exists entities_canonical_name_idx on entities (canonical_name);
create index if not exists entities_type_idx           on entities (entity_type);

create table if not exists edges (
  id                uuid primary key default gen_random_uuid(),
  source_entity_id  uuid references entities(id) on delete cascade,
  target_entity_id  uuid references entities(id) on delete cascade,
  relationship_type text not null,
  weight            float default 1.0,
  context           text,
  source_doc_id     uuid references documents(id) on delete cascade,
  created_at        timestamptz default now(),
  unique (source_entity_id, target_entity_id, relationship_type)
);
grant all on table public.edges to anon, authenticated, service_role;

create index if not exists edges_source_idx on edges (source_entity_id);
create index if not exists edges_target_idx on edges (target_entity_id);

create table if not exists chunk_entities (
  chunk_id  uuid references chunks(id)   on delete cascade,
  entity_id uuid references entities(id) on delete cascade,
  primary key (chunk_id, entity_id)
);
grant all on table public.chunk_entities to anon, authenticated, service_role;

create index if not exists chunk_entities_entity_idx on chunk_entities (entity_id);

create table if not exists communities (
  id         uuid primary key default gen_random_uuid(),
  label      text not null,
  summary    text not null,
  embedding  vector(768),
  entity_ids uuid[] not null,
  created_at timestamptz default now()
);
grant all on table public.communities to anon, authenticated, service_role;

create index if not exists communities_embedding_idx
  on communities using ivfflat (embedding vector_cosine_ops) with (lists = 20);

create table if not exists jobs (
  id           uuid primary key default gen_random_uuid(),
  status       text not null default 'pending' check (status in ('pending', 'processing', 'completed', 'failed')),
  filename     text not null,
  file_size    bigint,
  doc_type     text,
  storage_path text,
  document_id  uuid references documents(id) on delete set null,
  error        text,
  progress     jsonb default '{}',
  created_at   timestamptz default now(),
  updated_at   timestamptz default now()
);
grant all on table public.jobs to anon, authenticated, service_role;

create index if not exists jobs_status_idx on jobs (status);
create index if not exists jobs_created_at_idx on jobs (created_at);

create or replace function set_updated_at()
returns trigger language plpgsql as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

create trigger jobs_updated_at
  before update on jobs
  for each row execute function set_updated_at();

-- ============================================================
-- SQL Functions
-- ============================================================

-- find_nearby_entities: cosine neighbor search for entity linker
create or replace function find_nearby_entities(
  query_embedding   vector,
  distance_threshold float,
  max_results       int default 20
)
returns setof entities
language sql stable
as $$
  select *
  from   entities
  where  embedding <=> query_embedding < distance_threshold
  order  by embedding <=> query_embedding
  limit  max_results;
$$;

-- search_chunks_vector: IVFFlat cosine search on child chunks only
create or replace function search_chunks_vector(
  query_embedding vector,
  match_count     int default 10
)
returns setof chunks
language sql stable
as $$
  select *
  from   chunks
  where  is_parent = false
  order  by embedding <=> query_embedding
  limit  match_count;
$$;

-- search_entities_vector: IVFFlat cosine search on entities
create or replace function search_entities_vector(
  query_embedding vector,
  match_count     int default 10
)
returns setof entities
language sql stable
as $$
  select *
  from   entities
  order  by embedding <=> query_embedding
  limit  match_count;
$$;

-- expand_entity_graph: cycle-safe recursive CTE for multi-hop traversal
-- Returns all reachable entity IDs within max_hops of the seed set.
create or replace function expand_entity_graph(
  seed_ids uuid[],
  max_hops int default 2
)
returns table(entity_id uuid)
language sql stable
as $$
  with recursive graph_walk(entity_id, visited, depth) as (
    -- base: seed entities
    select
      unnest(seed_ids),
      seed_ids,
      0
    union all
    -- recursive: walk edges in both directions
    select
      case
        when e.source_entity_id = gw.entity_id then e.target_entity_id
        else e.source_entity_id
      end,
      gw.visited || array[
        case
          when e.source_entity_id = gw.entity_id then e.target_entity_id
          else e.source_entity_id
        end
      ],
      gw.depth + 1
    from graph_walk gw
    join edges e
      on e.source_entity_id = gw.entity_id
      or e.target_entity_id = gw.entity_id
    where gw.depth < max_hops
      and not (
        case
          when e.source_entity_id = gw.entity_id then e.target_entity_id
          else e.source_entity_id
        end = any(gw.visited)
      )
  )
  select distinct entity_id from graph_walk;
$$;

-- search_communities_vector: IVFFlat cosine search on communities
create or replace function search_communities_vector(
  query_embedding vector,
  match_count     int default 5
)
returns setof communities
language sql stable
as $$
  select *
  from   communities
  order  by embedding <=> query_embedding
  limit  match_count;
$$;
