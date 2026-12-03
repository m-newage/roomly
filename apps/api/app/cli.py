"""Management commands.

  python -m app.cli approve-user --object-id <employee's Entra user object id> --email a@corp.com --name "A B" --role ADMIN
  python -m app.cli deactivate-user --object-id <id>
  python -m app.cli list-users

The object id is the *user's* Object ID (Entra admin centre -> Users -> the person -> Object ID, or the `oid`
claim). It is NOT the Object ID on the Roomly app registration, which identifies the application.
"""
import argparse
import asyncio
import sys
import uuid

from sqlalchemy import select

from app.core.config import settings
from app.db.session import SessionLocal, engine
from app.models import User, UserRole
from app.services import sessions


def _guid(value: str) -> str:
    try:
        return str(uuid.UUID(value.strip())).lower()
    except ValueError:
        raise argparse.ArgumentTypeError(f"{value!r} is not a GUID")


def _check_not_app_id(object_id: str) -> None:
    if object_id in (settings.ms_client_id.lower(), settings.ms_tenant_id.lower()):
        sys.exit("That is the application (client) ID or tenant ID, not an employee's user Object ID. "
                 "Use Entra admin centre -> Users -> (the person) -> Object ID.")


async def approve(a: argparse.Namespace) -> None:
    tenant = a.tenant_id or settings.ms_tenant_id.lower()
    _check_not_app_id(a.object_id)
    async with SessionLocal() as s:
        user = (await s.execute(select(User).where(User.tenant_id == tenant, User.object_id == a.object_id))).scalar_one_or_none()
        if user is None and a.link_login_id:
            user = (await s.execute(select(User).where(User.domain_id == a.link_login_id.strip().lower()))).scalar_one_or_none()
            if user is None:
                sys.exit(f"No existing user with login ID {a.link_login_id!r}")
            if user.object_id:
                sys.exit("That user is already linked to a different Microsoft identity")
        created = user is None
        if created:
            if not (a.email and a.name):
                sys.exit("--email and --name are required to create a new user")
            domain = (a.login_id or a.email).strip().lower()
            if (await s.execute(select(User).where(User.domain_id == domain))).scalar_one_or_none():
                sys.exit(f"Login ID {domain!r} already exists. Use --link-login-id {domain} to attach this identity to it.")
            user = User(name=a.name, domain_id=domain, email=a.email, role=UserRole.EMPLOYEE)
            s.add(user)
        user.tenant_id, user.object_id = tenant, a.object_id
        if a.name:
            user.name = a.name
        if a.email:
            user.email = a.email
        role_changed = a.role is not None and user.role != UserRole(a.role)
        if a.role:
            user.role, user.manual_role = UserRole(a.role), True
        user.active = True
        await s.flush()
        if role_changed:
            await sessions.revoke_user_sessions(s, user.id)  # make them sign in again with the new role
        await s.commit()
        print(f"{'Created' if created else 'Updated'} {user.name} <{user.email}> role={user.role.value} tenant={tenant} object_id={a.object_id}")


async def deactivate(a: argparse.Namespace) -> None:
    async with SessionLocal() as s:
        user = (await s.execute(select(User).where(User.tenant_id == (a.tenant_id or settings.ms_tenant_id.lower()),
                                                   User.object_id == a.object_id))).scalar_one_or_none()
        if user is None:
            sys.exit("No such approved user")
        user.active = False
        await sessions.revoke_user_sessions(s, user.id)
        await s.commit()
        print(f"Deactivated {user.name}; sessions revoked")


async def list_users(_: argparse.Namespace) -> None:
    async with SessionLocal() as s:
        for u in (await s.execute(select(User).where(User.object_id.is_not(None)).order_by(User.name))).scalars():
            print(f"{u.object_id}  {u.role.value:<14} {'active' if u.active else 'INACTIVE':<8} {u.name} <{u.email}>")


def main(argv: list[str] | None = None) -> None:
    p = argparse.ArgumentParser(prog="python -m app.cli", description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = p.add_subparsers(dest="cmd", required=True)
    ap = sub.add_parser("approve-user", help="approve (or update) an employee's Microsoft identity for Roomly")
    ap.add_argument("--object-id", required=True, type=_guid, help="the employee's Entra user Object ID (oid)")
    ap.add_argument("--tenant-id", type=_guid, help="defaults to MS_TENANT_ID")
    ap.add_argument("--email")
    ap.add_argument("--name")
    ap.add_argument("--role", choices=[r.value for r in UserRole], help="default EMPLOYEE for new users")
    ap.add_argument("--login-id", help="Roomly login ID for a new user (default: the e-mail)")
    ap.add_argument("--link-login-id", help="attach this identity to an existing Roomly user with this login ID")
    ap.set_defaults(fn=approve)
    dp = sub.add_parser("deactivate-user", help="block an approved user and revoke their sessions")
    dp.add_argument("--object-id", required=True, type=_guid)
    dp.add_argument("--tenant-id", type=_guid)
    dp.set_defaults(fn=deactivate)
    sub.add_parser("list-users", help="list users approved for Microsoft sign-in").set_defaults(fn=list_users)
    args = p.parse_args(argv)

    async def run() -> None:
        try:
            await args.fn(args)
        finally:
            await engine.dispose()

    asyncio.run(run())


if __name__ == "__main__":
    main()
