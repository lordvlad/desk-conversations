package com.github.lordvlad.deskconversations.logic

/** Endpoint host and recognizer resource name for Cloud Speech-to-Text v2. */
object GoogleSttEndpoint {
    const val PORT = 443

    /** Id of the implicit recognizer: lets a request carry the full recognition config without a stored recognizer. */
    const val IMPLICIT_RECOGNIZER = "_"

    private val LOCATION = Regex("^[a-z][a-z0-9-]{0,62}$")
    private val RECOGNIZER_ID = Regex("^(_|[a-z]([a-z0-9-]{0,61}[a-z0-9])?)$")
    private val PROJECT = Regex("^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$")
    private val FULL_PATH = Regex("^projects/[^/\\s]+/locations/[a-z][a-z0-9-]*/recognizers/(_|[a-z][a-z0-9-]*)$")

    /** `global` (or blank) → `speech.googleapis.com`, everything else → `<location>-speech.googleapis.com`. */
    fun host(location: String): String {
        val loc = normalizeLocation(location)
        return if (loc == "global") "speech.googleapis.com" else "$loc-speech.googleapis.com"
    }

    fun normalizeLocation(location: String): String {
        val loc = location.trim().lowercase().ifEmpty { "global" }
        require(LOCATION.matches(loc)) { "invalid location: $location" }
        return loc
    }

    /**
     * `projects/{project}/locations/{location}/recognizers/{recognizer}`. A blank [recognizer] means the implicit
     * recognizer `_`; a value that is already a full recognizer path must match [projectId] and [location].
     */
    fun recognizerPath(projectId: String, location: String, recognizer: String): String {
        val project = projectId.trim()
        require(PROJECT.matches(project)) { "invalid projectId" }
        val loc = normalizeLocation(location)
        val id = recognizer.trim().ifEmpty { IMPLICIT_RECOGNIZER }
        if (id.contains('/')) {
            require(FULL_PATH.matches(id)) { "invalid recognizer path" }
            require(id.startsWith("projects/$project/locations/$loc/")) {
                "recognizer path does not match projectId/location"
            }
            return id
        }
        require(RECOGNIZER_ID.matches(id)) { "invalid recognizer id" }
        return "projects/$project/locations/$loc/recognizers/$id"
    }
}
