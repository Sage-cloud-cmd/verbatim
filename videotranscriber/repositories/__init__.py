"""Feature-oriented persistence interfaces.

These modules are migration seams over the shared SQLite implementation.  They
let callers depend on one business area at a time while transactions and legacy
monkeypatch points remain stable during the gradual split.
"""

