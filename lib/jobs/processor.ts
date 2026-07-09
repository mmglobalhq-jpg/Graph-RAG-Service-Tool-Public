import { parseDocument } from "@/lib/ingestion/docling";
import { chunkDocument } from "@/lib/ingestion/chunker";
import { embedBatch } from "@/lib/ingestion/embedder";
import { extractEntities } from "@/lib/ingestion/extractor";
import { normalizeEntities } from "@/lib/ingestion/normalizer";
import { linkEntities } from "@/lib/ingestion/linker";
import { supabase } from "@/lib/supabase/client";
import { downloadFromStaging, deleteFromStaging } from "@/lib/storage/ingest";
import { updateJob } from "@/lib/jobs/status";
import type { DBEntity } from "@/lib/ingestion/normalizer";
import type { ExtractionResult } from "@/lib/ingestion/extractor";

export interface ProcessJobParams {
  jobId: string;
  filename: string;
  docType: string;
}

export async function processJob(params: ProcessJobParams): Promise<void> {
  const { jobId, filename, docType } = params;

  let documentId: string | null = null;

  try {
    await updateJob(jobId, { status: "processing", progress: { stage: "downloading" } });
    // Stage 1: Download + parse
    const fileBuffer = await downloadFromStaging(jobId, filename);
    await updateJob(jobId, { progress: { stage: "parsing" } });
    const { markdown, metadata } = await parseDocument(fileBuffer, filename);

    // Stage 2: Chunk
    await updateJob(jobId, { progress: { stage: "chunking" } });
    const { parents, children } = chunkDocument(markdown);

    // Stage 3: Embed all chunks
    await updateJob(jobId, { progress: { stage: "embedding" } });
    const allContents = [...parents.map((c) => c.content), ...children.map((c) => c.content)];
    const allEmbeddings = await embedBatch(allContents);
    const parentEmbeddings = allEmbeddings.slice(0, parents.length);
    const childEmbeddings = allEmbeddings.slice(parents.length);

    // Stage 4: Extract entities per child chunk
    await updateJob(jobId, { progress: { stage: "extracting" } });
    const extractionResults = await Promise.allSettled(
      children.map((child) => extractEntities(child.content))
    );
    const successfulExtractions = extractionResults.filter(
      (r): r is PromiseFulfilledResult<ExtractionResult> => r.status === "fulfilled"
    );
    if (successfulExtractions.length === 0 && children.length > 0) {
      throw new Error("All entity extraction attempts failed");
    }

    // Stage 5: Normalize entities
    const { data: existingEntities } = await supabase
      .from("entities")
      .select("id, canonical_name, name, description, source_doc_ids");

    const allExtracted = successfulExtractions.flatMap((r) => r.value.entities);
    const allRelationships = successfulExtractions.flatMap((r) => r.value.relationships);
    const normalized = normalizeEntities(allExtracted, (existingEntities ?? []) as DBEntity[]);

    // DB writes
    await updateJob(jobId, { progress: { stage: "writing" } });

    // Insert document
    const { data: docRow, error: docError } = await supabase
      .from("documents")
      .insert({ title: filename, source: filename, doc_type: docType, metadata })
      .select("id")
      .single();
    if (docError || !docRow) throw new Error(`Failed to insert document: ${docError?.message}`);
    documentId = (docRow as { id: string }).id;

    // Insert parent chunks
    const parentRows = parents.map((p, i) => ({
      document_id: documentId,
      parent_id: null,
      content: p.content,
      embedding: parentEmbeddings[i],
      chunk_index: p.chunkIndex,
      is_parent: true,
      token_count: p.tokenCount,
    }));
    const { data: insertedParents, error: parentsError } = await supabase
      .from("chunks")
      .insert(parentRows)
      .select("id, chunk_index");
    if (parentsError) throw new Error(`Failed to insert parent chunks: ${parentsError.message}`);

    const parentIdByIndex = new Map<number, string>(
      (insertedParents ?? []).map((p: { id: string; chunk_index: number }) => [p.chunk_index, p.id])
    );

    // Insert child chunks
    const childRows = children.map((c, i) => ({
      document_id: documentId,
      parent_id: c.parentIndex !== undefined ? (parentIdByIndex.get(c.parentIndex) ?? null) : null,
      content: c.content,
      embedding: childEmbeddings[i],
      chunk_index: c.chunkIndex,
      is_parent: false,
      token_count: c.tokenCount,
    }));
    const { data: insertedChildren, error: childrenError } = await supabase
      .from("chunks")
      .insert(childRows)
      .select("id, chunk_index");
    if (childrenError) throw new Error(`Failed to insert child chunks: ${childrenError.message}`);

    const childIdByIndex = new Map<number, string>(
      (insertedChildren ?? []).map((c: { id: string; chunk_index: number }) => [c.chunk_index, c.id])
    );

    // Upsert entities
    const newEntities = normalized.filter((e) => !e.isDuplicate);
    const entityIdByCanonical = new Map<string, string>();

    // Embed entity descriptions for semantic linking
    const entityTexts = newEntities.map((e) => e.description?.trim() || e.name);
    const entityEmbeddings = newEntities.length > 0 ? await embedBatch(entityTexts) : [];

    if (newEntities.length > 0) {
      const entityRows = newEntities.map((e, i) => ({
        name: e.name,
        canonical_name: e.canonical_name,
        entity_type: e.entity_type,
        description: e.description,
        embedding: entityEmbeddings[i],
        source_doc_ids: [documentId],
      }));
      const { data: insertedEntities, error: entityError } = await supabase
        .from("entities")
        .insert(entityRows)
        .select("id, canonical_name");
      if (entityError) throw new Error(`Failed to insert entities: ${entityError.message}`);
      for (const e of (insertedEntities ?? []) as { id: string; canonical_name: string }[]) {
        entityIdByCanonical.set(e.canonical_name, e.id);
      }
    }

    // Merge duplicate entities — append this doc to their source_doc_ids atomically
    const mergedEntities = normalized.filter((e) => e.isDuplicate && e.mergeTargetId);
    for (const merged of mergedEntities) {
      if (!merged.mergeTargetId) continue;
      await supabase.rpc("append_source_doc_id", {
        entity_id: merged.mergeTargetId,
        doc_id: documentId!,
      });
      entityIdByCanonical.set(merged.mergeTargetCanonical!, merged.mergeTargetId);
    }

    // Insert edges
    let edgesInserted = 0;
    for (const rel of allRelationships) {
      const sourceCanonical = normalized.find((e) => e.name.toLowerCase() === rel.source.toLowerCase())?.canonical_name;
      const targetCanonical = normalized.find((e) => e.name.toLowerCase() === rel.target.toLowerCase())?.canonical_name;
      const sourceId = sourceCanonical ? entityIdByCanonical.get(sourceCanonical) : undefined;
      const targetId = targetCanonical ? entityIdByCanonical.get(targetCanonical) : undefined;
      if (!sourceId || !targetId || sourceId === targetId) continue;
      const { error: edgeError } = await supabase.from("edges").insert({
        source_entity_id: sourceId,
        target_entity_id: targetId,
        relationship_type: rel.type,
        weight: rel.confidence,
        context: rel.context,
        source_doc_id: documentId,
      });
      if (!edgeError) edgesInserted++;
      if (edgeError) {
        console.warn(`[processor] Failed to insert edge ${rel.source}→${rel.target}:`, edgeError.message);
      }
    }

    // Insert chunk_entities junction
    const chunkEntityRows: { chunk_id: string; entity_id: string }[] = [];
    for (let ci = 0; ci < children.length; ci++) {
      const chunkId = childIdByIndex.get(children[ci].chunkIndex);
      if (!chunkId) continue;
      const chunkResult = extractionResults[ci];
      if (chunkResult.status !== "fulfilled") continue;
      for (const entity of chunkResult.value.entities) {
        const canonical = normalized.find((n) => n.name.toLowerCase() === entity.name.toLowerCase())?.canonical_name;
        const entityId = canonical ? entityIdByCanonical.get(canonical) : undefined;
        if (entityId) chunkEntityRows.push({ chunk_id: chunkId, entity_id: entityId });
      }
    }
    const uniqueChunkEntityRows = Array.from(
      new Map(chunkEntityRows.map((r) => [`${r.chunk_id}:${r.entity_id}`, r])).values()
    );
    if (uniqueChunkEntityRows.length > 0) {
      const { error: junctionError } = await supabase.from("chunk_entities").insert(uniqueChunkEntityRows);
      if (junctionError) throw new Error(`Failed to insert chunk_entities: ${junctionError.message}`);
    }

    // Stage 6: Semantic linking
    await updateJob(jobId, { progress: { stage: "linking" } });
    await linkEntities(documentId);

    await updateJob(jobId, {
      status: "completed",
      document_id: documentId,
      progress: {
        stage: "done",
        parents: parents.length,
        children: children.length,
        entities: normalized.length,
        relationships: edgesInserted,
      },
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.error(`[processor] Job ${jobId} failed:`, message);

    if (documentId) {
      // Cascades to chunks automatically (FK on delete cascade)
      try { await supabase.from("documents").delete().eq("id", documentId); } catch { /* ignore */ }
      // Clean up entities that only reference this document
      try {
        await supabase.rpc("delete_orphaned_entities", { doc_id: documentId });
      } catch { /* ignore cleanup errors */ }
    }

    await updateJob(jobId, { status: "failed", error: message });
  } finally {
    await deleteFromStaging(jobId, filename).catch((e) =>
      console.warn(`[processor] Failed to delete staging file for job ${jobId}:`, e)
    );
  }
}
