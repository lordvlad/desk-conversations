package com.github.lordvlad.deskconversations.logic

import kotlin.math.sqrt

/**
 * Online cosine clusterer for speaker embeddings: every utterance embedding is assigned to the closest existing
 * cluster when the cosine similarity reaches [threshold], otherwise it opens a new cluster (`spk-1`, `spk-2`, …).
 *
 * - Centroids are kept unit-length and updated as a running mean whose weight is capped at [maxCentroidWeight]; once
 *   the cap is reached each new sample moves the centroid by at most `1 / (maxCentroidWeight + 1)` of its distance, so
 *   a long session cannot freeze the centroid and a single outlier cannot drag it far (bounded drift).
 * - Only samples that reach the threshold update a centroid, so the cluster never absorbs foreign voices.
 * - At [maxClusters] no further clusters are created: the nearest one is returned as a *forced* assignment without
 *   touching its centroid (a clamp on memory and on label explosion in noisy rooms).
 *
 * Not thread-safe; the sherpa worker thread is the only caller.
 */
class OnlineSpeakerClusterer(
    val threshold: Float,
    val maxClusters: Int = DEFAULT_MAX_CLUSTERS,
    val maxCentroidWeight: Int = DEFAULT_MAX_CENTROID_WEIGHT,
) {
    init {
        require(threshold > -1f && threshold < 1f) { "threshold must be within (-1, 1)" }
        require(maxClusters >= 1) { "maxClusters must be >= 1" }
        require(maxCentroidWeight >= 1) { "maxCentroidWeight must be >= 1" }
    }

    data class Assignment(
        val label: String,
        /** cosine to the cluster centroid before the update, clamped to 0..1 (1.0 for a freshly created cluster) */
        val confidence: Float,
        /** raw cosine similarity to the best centroid (1.0 for a new cluster) */
        val similarity: Float,
        val isNew: Boolean,
        /** the cluster limit was reached and the sample is below the threshold: nearest cluster, centroid untouched */
        val isForced: Boolean,
    )

    private class Cluster(val label: String, val centroid: FloatArray, var weight: Int)

    private val clusters = ArrayList<Cluster>()
    private var nextId = 1
    private var dim = -1

    val size: Int get() = clusters.size

    val labels: List<String> get() = clusters.map { it.label }

    /** copy of the (unit-length) centroid, or null for an unknown label */
    fun centroid(label: String): FloatArray? = clusters.firstOrNull { it.label == label }?.centroid?.copyOf()

    fun weight(label: String): Int = clusters.firstOrNull { it.label == label }?.weight ?: 0

    fun reset() {
        clusters.clear()
        nextId = 1
        dim = -1
    }

    /**
     * Assigns [embedding] and returns the decision, or null when the embedding is degenerate (zero or non-finite
     * norm). Throws [IllegalArgumentException] when the dimension differs from earlier embeddings.
     */
    fun assign(embedding: FloatArray): Assignment? {
        require(embedding.isNotEmpty()) { "empty embedding" }
        if (dim == -1) dim = embedding.size
        require(embedding.size == dim) { "embedding dimension ${embedding.size} != $dim" }
        val e = normalized(embedding) ?: return null

        var best: Cluster? = null
        var bestSim = -2f
        for (c in clusters) {
            val s = dot(c.centroid, e)
            if (s > bestSim) {
                bestSim = s
                best = c
            }
        }

        if (best != null && bestSim >= threshold) {
            val confidence = bestSim.coerceIn(0f, 1f)
            update(best, e)
            return Assignment(best.label, confidence, bestSim, isNew = false, isForced = false)
        }
        if (clusters.size < maxClusters) {
            val c = Cluster("spk-${nextId++}", e, 1)
            clusters.add(c)
            return Assignment(c.label, 1f, 1f, isNew = true, isForced = false)
        }
        // clusters is non-empty here (maxClusters >= 1)
        val nearest = best!!
        return Assignment(nearest.label, bestSim.coerceIn(0f, 1f), bestSim, isNew = false, isForced = true)
    }

    private fun update(c: Cluster, e: FloatArray) {
        val w = c.weight.toFloat()
        var norm = 0.0
        for (i in e.indices) {
            val v = (c.centroid[i] * w + e[i]) / (w + 1f)
            c.centroid[i] = v
            norm += v.toDouble() * v
        }
        val inv = 1f / sqrt(norm).toFloat()
        for (i in e.indices) c.centroid[i] *= inv
        if (c.weight < maxCentroidWeight) c.weight++
    }

    companion object {
        const val DEFAULT_MAX_CLUSTERS = 12
        const val DEFAULT_MAX_CENTROID_WEIGHT = 20

        fun dot(a: FloatArray, b: FloatArray): Float {
            var s = 0.0
            for (i in a.indices) s += a[i].toDouble() * b[i]
            return s.toFloat()
        }

        /** unit-length copy, or null for a zero / non-finite vector */
        fun normalized(v: FloatArray): FloatArray? {
            var n = 0.0
            for (x in v) n += x.toDouble() * x
            if (!n.isFinite() || n < 1e-12) return null
            val inv = (1.0 / sqrt(n)).toFloat()
            return FloatArray(v.size) { v[it] * inv }
        }
    }
}
