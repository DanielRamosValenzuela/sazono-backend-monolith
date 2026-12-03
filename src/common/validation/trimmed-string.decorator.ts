import { applyDecorators } from '@nestjs/common';
import { Transform } from 'class-transformer';
import { IsNotEmpty, IsString, MaxLength } from 'class-validator';

interface TrimmedStringOptions {
  max: number;
  allowEmpty?: boolean;
}

const trim = ({ value }: { value: unknown }): unknown =>
  typeof value === 'string' ? value.trim() : value;

export function TrimmedString({
  max,
  allowEmpty = false,
}: TrimmedStringOptions): PropertyDecorator {
  return applyDecorators(
    Transform(trim),
    IsString(),
    ...(allowEmpty ? [] : [IsNotEmpty()]),
    MaxLength(max),
  );
}
