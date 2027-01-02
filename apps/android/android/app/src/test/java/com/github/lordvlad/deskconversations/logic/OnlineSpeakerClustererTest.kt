package com.github.lordvlad.deskconversations.logic

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Test
import kotlin.math.acos
import kotlin.math.cos
import kotlin.math.sin

class OnlineSpeakerClustererTest {
    /** unit vector at [deg] degrees in the first two dimensions of a 4-d space */
    private fun at(deg: Double): FloatArray {
        val r = Math.toRadians(deg)
        return floatArrayOf(cos(r).toFloat(), sin(r).toFloat(), 0f, 0f)
    }

    private fun angleBetween(a: FloatArray, b: FloatArray): Double =
        Math.toDegrees(acos(OnlineSpeakerClusterer.dot(a, b).coerceIn(-1f, 1f).toDouble()))

    @Test
    fun firstEmbeddingOpensSpeakerOne() {
        val c = OnlineSpeakerClusterer(0.5f)
        val a = c.assign(at(0.0))!!
        assertEquals("spk-1", a.label)
        assertTrue(a.isNew)
        assertEquals(1f, a.confidence, 0f)
        assertEquals(1, c.size)
    }

    @Test
    fun similarVoiceJoinsClusterDifferentVoiceOpensNewOne() {
        val c = OnlineSpeakerClusterer(0.5f)
        c.assign(at(0.0))
        val same = c.assign(at(20.0))!!
        assertEquals("spk-1", same.label)
        assertFalse(same.isNew)
        assertEquals(cos(Math.toRadians(20.0)).toFloat(), same.similarity, 1e-4f)

        val other = c.assign(at(90.0))!!
        assertEquals("spk-2", other.label)
        assertTrue(other.isNew)
        // a later utterance of the second voice maps to spk-2, not spk-1
        assertEquals("spk-2", c.assign(at(100.0))!!.label)
        assertEquals(listOf("spk-1", "spk-2"), c.labels)
    }

    @Test
    fun thresholdIsInclusiveBoundary() {
        val c = OnlineSpeakerClusterer(0.5f) // cos 60° = 0.5
        c.assign(at(0.0))
        assertEquals("spk-1", c.assign(at(59.0))!!.label)
        val c2 = OnlineSpeakerClusterer(0.5f)
        c2.assign(at(0.0))
        assertEquals("spk-2", c2.assign(at(61.0))!!.label)
    }

    @Test
    fun belowThresholdSampleDoesNotMoveExistingCentroid() {
        val c = OnlineSpeakerClusterer(0.5f)
        c.assign(at(0.0))
        val before = c.centroid("spk-1")!!
        c.assign(at(80.0)) // opens spk-2
        assertEquals(0.0, angleBetween(before, c.centroid("spk-1")!!), 1e-3)
    }

    @Test
    fun centroidWeightIsCappedSoDriftPerSampleStaysBounded() {
        val cap = 20
        val c = OnlineSpeakerClusterer(0.5f, maxCentroidWeight = cap)
        repeat(100) { c.assign(at(0.0)) }
        assertEquals(cap, c.weight("spk-1"))

        val before = c.centroid("spk-1")!!
        // accepted but far (cos 53° ≈ 0.6 ≥ 0.5): the centroid may move by atan(sin / (cap + cos)) ≈ 2.2° at most
        val a = c.assign(at(53.0))!!
        assertEquals("spk-1", a.label)
        val moved = angleBetween(before, c.centroid("spk-1")!!)
        assertTrue("moved $moved°", moved in 1.0..2.6)
        assertEquals(cap, c.weight("spk-1"))

        // a young cluster (weight 1) follows much faster - the cap, not luck, bounds the drift above
        val young = OnlineSpeakerClusterer(0.5f, maxCentroidWeight = cap)
        young.assign(at(0.0))
        val youngBefore = young.centroid("spk-1")!!
        young.assign(at(53.0))
        assertTrue(angleBetween(youngBefore, young.centroid("spk-1")!!) > 20.0)
    }

    @Test
    fun centroidStaysUnitLength() {
        val c = OnlineSpeakerClusterer(0.2f)
        for (deg in listOf(0.0, 10.0, -15.0, 30.0, 5.0)) c.assign(at(deg))
        val v = c.centroid("spk-1")!!
        assertEquals(1f, OnlineSpeakerClusterer.dot(v, v), 1e-5f)
    }

    @Test
    fun clusterLimitForcesNearestAndLeavesCentroidAlone() {
        val c = OnlineSpeakerClusterer(0.9f, maxClusters = 2)
        c.assign(at(0.0))
        c.assign(at(90.0))
        val before = c.centroid("spk-2")!!
        val forced = c.assign(at(135.0))!! // closer to spk-2 (45° away) than to spk-1 (135°), below threshold
        assertTrue(forced.isForced)
        assertFalse(forced.isNew)
        assertEquals("spk-2", forced.label)
        assertEquals(2, c.size)
        assertEquals(0.0, angleBetween(before, c.centroid("spk-2")!!), 1e-3)
        assertTrue(forced.confidence in 0f..1f)
    }

    @Test
    fun confidenceIsClampedCosine() {
        val c = OnlineSpeakerClusterer(0.1f)
        c.assign(at(0.0))
        val a = c.assign(at(45.0))!!
        assertEquals(0.7071f, a.confidence, 1e-3f)
        assertEquals(a.similarity, a.confidence, 0f)
    }

    @Test
    fun degenerateAndMismatchedEmbeddings() {
        val c = OnlineSpeakerClusterer(0.5f)
        assertNull(c.assign(floatArrayOf(0f, 0f, 0f, 0f)))
        assertNull(c.assign(floatArrayOf(Float.NaN, 1f, 0f, 0f)))
        assertEquals(0, c.size)
        assertNotNull(c.assign(at(0.0)))
        try {
            c.assign(floatArrayOf(1f, 0f))
            fail("dimension mismatch must throw")
        } catch (_: IllegalArgumentException) {
        }
    }

    @Test
    fun scaleOfTheEmbeddingDoesNotMatter() {
        val c = OnlineSpeakerClusterer(0.5f)
        c.assign(at(0.0))
        val loud = at(5.0).map { it * 40f }.toFloatArray()
        assertEquals("spk-1", c.assign(loud)!!.label)
    }

    @Test
    fun resetRestartsNumbering() {
        val c = OnlineSpeakerClusterer(0.5f)
        c.assign(at(0.0))
        c.assign(at(90.0))
        c.reset()
        assertEquals(0, c.size)
        assertEquals("spk-1", c.assign(at(90.0))!!.label)
    }

    @Test
    fun invalidConfigurationIsRejected() {
        for (bad in listOf({ OnlineSpeakerClusterer(1f) }, { OnlineSpeakerClusterer(0.5f, maxClusters = 0) }, { OnlineSpeakerClusterer(0.5f, maxCentroidWeight = 0) })) {
            try {
                bad()
                fail("expected IllegalArgumentException")
            } catch (_: IllegalArgumentException) {
            }
        }
    }
}
