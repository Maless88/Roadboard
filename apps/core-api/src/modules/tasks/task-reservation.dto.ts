import { Transform, Type } from 'class-transformer';
import { IsDate, IsOptional, IsString, Matches, MaxLength } from 'class-validator';


export class TaskReservationDto {

  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @IsString()
  @MaxLength(80)
  @Matches(/^[^\p{C}\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}]+$/u, {
    message: 'agentLabel must be a non-empty single line without control or invisible characters',
  })
  agentLabel!: string;
}


export class ForceReleaseTaskDto {

  @Type(() => Date)
  @IsDate()
  since!: Date;
}


export class SeenReservationDto {

  // Without the transform, 0 and false would be accepted as dates of 1970.
  @IsOptional()
  @Type(() => Date)
  @Transform(({ value, obj, key }) => (typeof obj[key] === 'string' ? value : obj[key]))
  @IsDate()
  reservationSince?: Date | null;
}
