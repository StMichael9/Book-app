import inspect


def test_async_routes_never_run_database_work_on_the_event_loop(app_modules):
    """An `async def` route that takes a database session must hand its work to the thread pool. On the event loop, one slow
    database call froze every request on the server for about 20 s (2 Dec)."""
    from fastapi.routing import APIRoute
    from sqlalchemy.orm import Session
    offenders = []
    for route in app_modules["main"].app.routes:
        if not isinstance(route, APIRoute) or not inspect.iscoroutinefunction(route.endpoint):
            continue
        takes_db = any(p.annotation is Session for p in inspect.signature(route.endpoint).parameters.values())
        if takes_db and "run_in_threadpool" not in inspect.getsource(route.endpoint):
            offenders.append(route.path)
    assert offenders == []
