terraform {
  required_version = ">= 1.5"
  required_providers {
    aws = { source = "hashicorp/aws", version = "~> 5.0" }
  }
}

provider "aws" {
  region = var.region
}

# --- Variables ---

variable "region" {
  type    = string
  default = "us-east-1"
}

variable "instance_type" {
  type    = string
  default = "t3.small"
}

variable "storage_gb" {
  type    = number
  default = 100
  description = "Size of the EBS data volume in GB"
}

variable "domain" {
  type        = string
  default     = ""
  description = "FQDN to point at this Jet (e.g. jet.example.com). Leave empty to use IP only or managed safecloud.network name."
}

variable "hosted_zone_id" {
  type        = string
  default     = ""
  description = "Route53 hosted zone ID for the domain. Required if domain is set."
}

variable "ssh_key_name" {
  type        = string
  description = "Name of an existing EC2 key pair for SSH access"
}

variable "safecloud_version" {
  type    = string
  default = "5.5.0"
}

variable "registrar_url" {
  type    = string
  default = ""
  description = "Registrar URL for managed safecloud.network names. Leave empty to skip registration."
}

variable "registrar_key" {
  type    = string
  default = ""
  description = "Registrar Ed25519 public key (hex). Required if registrar_url is set."
}

# --- Data ---

data "aws_ami" "ubuntu" {
  most_recent = true
  owners      = ["099720109477"] # Canonical
  filter {
    name   = "name"
    values = ["ubuntu/images/hvm-ssd-gp3/ubuntu-noble-24.04-amd64-server-*"]
  }
  filter {
    name   = "virtualization-type"
    values = ["hvm"]
  }
}

# --- Security group ---

resource "aws_security_group" "jet" {
  name_prefix = "safecloud-jet-"
  description = "Safecloud Jet: SSH, HTTP, HTTPS"

  ingress {
    description = "SSH"
    from_port   = 22
    to_port     = 22
    protocol    = "tcp"
    cidr_blocks = ["0.0.0.0/0"]
  }

  ingress {
    description = "HTTP (ACME challenges)"
    from_port   = 80
    to_port     = 80
    protocol    = "tcp"
    cidr_blocks = ["0.0.0.0/0"]
  }

  ingress {
    description = "HTTPS"
    from_port   = 443
    to_port     = 443
    protocol    = "tcp"
    cidr_blocks = ["0.0.0.0/0"]
  }

  egress {
    from_port   = 0
    to_port     = 0
    protocol    = "-1"
    cidr_blocks = ["0.0.0.0/0"]
  }

  lifecycle { create_before_destroy = true }
}

# --- EC2 instance ---

resource "aws_instance" "jet" {
  ami                    = data.aws_ami.ubuntu.id
  instance_type          = var.instance_type
  key_name               = var.ssh_key_name
  vpc_security_group_ids = [aws_security_group.jet.id]

  root_block_device {
    volume_size = 20
    volume_type = "gp3"
  }

  user_data = templatefile("${path.module}/user-data.sh.tpl", {
    safecloud_version = var.safecloud_version
    storage_device    = "/dev/nvme1n1"
    domain            = var.domain
    registrar_url     = var.registrar_url
    registrar_key     = var.registrar_key
  })

  tags = {
    Name = "safecloud-jet"
  }
}

# --- EBS data volume ---

resource "aws_ebs_volume" "data" {
  availability_zone = aws_instance.jet.availability_zone
  size              = var.storage_gb
  type              = "gp3"
  encrypted         = true

  tags = {
    Name = "safecloud-jet-data"
  }
}

resource "aws_volume_attachment" "data" {
  device_name = "/dev/sdf"
  volume_id   = aws_ebs_volume.data.id
  instance_id = aws_instance.jet.id
}

# --- Optional Route53 record ---

resource "aws_route53_record" "jet" {
  count   = var.domain != "" && var.hosted_zone_id != "" ? 1 : 0
  zone_id = var.hosted_zone_id
  name    = var.domain
  type    = "A"
  ttl     = 60
  records = [aws_instance.jet.public_ip]
}

# --- Outputs ---

output "public_ip" {
  value = aws_instance.jet.public_ip
}

output "ssh" {
  value = "ssh ubuntu@${aws_instance.jet.public_ip}"
}

output "jet_url" {
  value = var.domain != "" ? "https://${var.domain}" : "http://${aws_instance.jet.public_ip}:8080"
}
