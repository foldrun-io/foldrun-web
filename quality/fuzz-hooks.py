# Schemathesis hooks for quality/fuzz.sh (SCHEMATHESIS_HOOKS).
#
# Two routes take a .zip as their body (POST /v1/organization/skills/import and
# POST /v1/projects/{project}/import, application/zip, a binary string in
# the document). Schemathesis has no serializer for application/zip, so it
# reported "Serialization not possible" for both and never sent them a
# request; the fuzz counted that as an error during the run and failed
# (15 Dec 2026, after the skill import's document named the type). A zip is
# bytes on the wire, which the built-in application/octet-stream serializer
# already sends as they are: the two routes are now fuzzed with arbitrary
# bytes, and must refuse them cleanly.
import os
import runpy

import schemathesis

# The image's own hooks (its schema-coverage report), kept.
if os.path.exists("/app/hooks.py"):
    runpy.run_path("/app/hooks.py")

schemathesis.serializer.alias("application/zip", "application/octet-stream")
# The same for git's own bodies (POST /v1/git/{organization}/git-upload-pack
# and git-receive-pack, 19 Dec 2026).
schemathesis.serializer.alias("application/x-git-upload-pack-request", "application/octet-stream")
schemathesis.serializer.alias("application/x-git-receive-pack-request", "application/octet-stream")
