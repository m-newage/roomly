from pydantic import BaseModel, ConfigDict, model_validator
from pydantic.alias_generators import to_camel


class CamelModel(BaseModel):
    model_config = ConfigDict(alias_generator=to_camel, populate_by_name=True, extra="ignore")

    @model_validator(mode="before")
    @classmethod
    def _reject_nul(cls, data):
        """Postgres cannot store NUL bytes in text; reject them as a 422 instead of failing with a 500."""
        def bad(v):
            if isinstance(v, str):
                return "\x00" in v
            if isinstance(v, dict):
                return any(bad(x) for x in v.values())
            if isinstance(v, (list, tuple)):
                return any(bad(x) for x in v)
            return False
        if bad(data):
            raise ValueError("NUL characters are not allowed")
        return data
