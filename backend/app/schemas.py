from pydantic import BaseModel, EmailStr, Field, field_validator


class RegisterRequest(BaseModel):
    email: EmailStr
    password: str = Field(min_length=10, max_length=128)
    display_name: str = Field(min_length=1, max_length=48)

    @field_validator("display_name")
    @classmethod
    def clean_name(cls, value: str) -> str:
        value = " ".join(value.split()).strip()
        if not value:
            raise ValueError("Display name is required")
        return value


class LoginRequest(BaseModel):
    email: EmailStr
    password: str = Field(min_length=1, max_length=128)


class ProfileUpdateRequest(BaseModel):
    display_name: str = Field(min_length=1, max_length=48)

    @field_validator("display_name")
    @classmethod
    def clean_profile_name(cls, value: str) -> str:
        value = " ".join(value.split()).strip()
        if not value:
            raise ValueError("Display name is required")
        return value


class PasswordUpdateRequest(BaseModel):
    current_password: str = Field(min_length=1, max_length=128)
    new_password: str = Field(min_length=10, max_length=128)


class RoomCreateRequest(BaseModel):
    name: str = Field(default="Movie night", min_length=1, max_length=64)


class RoomJoinRequest(BaseModel):
    invitation_token: str = Field(min_length=30, max_length=100)


class MediaMetadata(BaseModel):
    title: str = Field(min_length=1, max_length=180)
    duration_seconds: float | None = Field(default=None, ge=0, le=60 * 60 * 24)
    thumbnail_data: str | None = Field(default=None, max_length=600_000)
